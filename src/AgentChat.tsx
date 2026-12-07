import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { fetchInsights } from './insightsApi.ts';
import { ModelBadge } from './Map.tsx';
import { modelIdentity } from './modelIdentity.ts';
import type { InsightsChat, LiveState } from './simulation.ts';

type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  timestamp: string | null;
  text: string;
};

type History =
  | { status: 'loading' }
  | { status: 'ready'; messages: ChatMessage[] }
  | { status: 'error'; message: string };

type ApprovalOption = { id: string; label: string; approve: boolean };
type PendingRequest = {
  id: string; kind: 'toolConfirmation' | 'question' | 'other';
  title: string; tool: string | null; detail: string | null; options: ApprovalOption[];
};

const formatTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const optionNames: Record<string, string> = { 'allow-once': 'Разрешить один раз', skip: 'Пропустить' };

function isMessage(value: unknown): value is ChatMessage {
  return value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'number' &&
    'role' in value && (value.role === 'user' || value.role === 'assistant') &&
    'timestamp' in value && (typeof value.timestamp === 'string' || value.timestamp === null) &&
    'text' in value && typeof value.text === 'string';
}

function isPendingRequest(value: unknown): value is PendingRequest {
  return value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string' &&
    'title' in value && typeof value.title === 'string' && 'options' in value && Array.isArray(value.options) &&
    value.options.every((option: unknown) => option !== null && typeof option === 'object' &&
      'id' in option && typeof option.id === 'string' && 'label' in option && typeof option.label === 'string' &&
      'approve' in option && typeof option.approve === 'boolean');
}

function agentApi(path: string, init: { body?: unknown; signal?: AbortSignal } = {}) {
  return fetch(`api/agent${path}`, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { 'X-Jarvis-Local': '1', ...init.body === undefined ? {} : { 'Content-Type': 'application/json' } },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    signal: init.signal,
  });
}

async function errorText(response: Response, fallback: string) {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') return data.error;
  } catch {
    // The fallback explains the failure when the body is not JSON.
  }
  return fallback;
}

function PendingApprovals({ sessionId, active, onAnswered }: {
  sessionId: string; active: boolean; onAnswered: () => void;
}) {
  const [requests, setRequests] = useState<PendingRequest[]>([]);
  const [error, setError] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!active) {
      setRequests([]);
      setError('');
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const response = await agentApi(`/pending?${new URLSearchParams({ session: sessionId })}`, { signal: controller.signal });
        if (!response.ok) throw new Error(await errorText(response, 'Не удалось получить запросы агента.'));
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || !('requests' in data) || !Array.isArray(data.requests) ||
            !data.requests.every(isPendingRequest)) throw new Error('Агент-хост вернул запросы в неизвестном формате.');
        if (!controller.signal.aborted) {
          setRequests(data.requests);
          setError('');
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Не удалось получить запросы агента.');
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, sessionId, revision]);

  async function respond(request: PendingRequest, option: ApprovalOption) {
    setSending(request.id);
    setError('');
    try {
      const response = await agentApi('/respond', { body: { session: sessionId, request: request.id, option: option.id } });
      if (!response.ok) throw new Error(await errorText(response, 'Ответ не передан агенту.'));
      setRequests((previous) => previous.filter((item) => item.id !== request.id));
      onAnswered();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Ответ не передан агенту.');
    } finally {
      setSending(null);
      setRevision((previous) => previous + 1);
    }
  }

  if (!active) return null;
  return (
    <section className="approval-requests" aria-label="Запросы агента" aria-live="polite">
      {requests.length === 0 && !error && <p className="chat-note" role="status">Агент ждёт ответа. Проверяем запрос…</p>}
      {error && <p className="chat-note" role="alert">{error}</p>}
      {requests.map((request) => {
        const approve = request.options.filter((option) => option.approve);
        const deny = request.options.filter((option) => !option.approve);
        const [primary, ...more] = approve;
        return <article key={request.id} className="approval-card" aria-busy={sending === request.id}>
          <header>
            <strong>{request.kind === 'toolConfirmation' ? 'Агент просит разрешение' : 'Агент ждёт ответа'}</strong>
            {request.tool && <span>{request.tool}</span>}
          </header>
          <p>{request.title}</p>
          {request.detail && <pre tabIndex={0} aria-label="Что будет выполнено">{request.detail}</pre>}
          {request.options.length > 0 ? <div className="approval-actions">
            {primary && <button type="button" className="accent" disabled={sending !== null}
              onClick={() => respond(request, primary)}>{optionNames[primary.id] ?? primary.label.replace(/`/g, '')}</button>}
            {deny.map((option) => <button type="button" key={option.id} disabled={sending !== null}
              onClick={() => respond(request, option)}>{optionNames[option.id] ?? option.label.replace(/`/g, '')}</button>)}
            {more.length > 0 && <details className="approval-more">
              <summary>Другие варианты</summary>
              {more.map((option) => <button type="button" key={option.id} disabled={sending !== null}
                onClick={() => respond(request, option)}>{option.label.replace(/`/g, '')}</button>)}
            </details>}
          </div> : <p className="chat-note">Ответить на этот запрос можно только в VS Code.</p>}
        </article>;
      })}
    </section>
  );
}

function ChatComposer({ sessionId, onSent }: { sessionId: string; onSent: () => void }) {
  const [text, setText] = useState('');
  const [status, setStatus] = useState<{ kind: 'idle' | 'sending' | 'sent' | 'error'; message: string }>({ kind: 'idle', message: '' });
  const inputId = useId();

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const message = text.trim();
    if (!message || status.kind === 'sending') return;
    setStatus({ kind: 'sending', message: 'Отправляем…' });
    try {
      const response = await agentApi('/send', { body: { session: sessionId, text: message } });
      if (!response.ok) throw new Error(await errorText(response, 'Сообщение не отправлено.'));
      const data: unknown = await response.json();
      const queued = Boolean(data && typeof data === 'object' && 'queued' in data && data.queued);
      setText('');
      setStatus({ kind: 'sent', message: queued ? 'Агент занят: сообщение поставлено в очередь.' : 'Отправлено агенту.' });
      onSent();
    } catch (reason) {
      setStatus({ kind: 'error', message: reason instanceof Error ? reason.message : 'Сообщение не отправлено.' });
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit();
  }

  return (
    <form className="chat-composer" onSubmit={submit}>
      <label htmlFor={inputId}>Задача или вопрос агенту</label>
      <textarea id={inputId} rows={3} value={text} maxLength={20000} placeholder="Напишите сообщение… (Ctrl+Enter — отправить)"
        onChange={(event) => {
          setText(event.currentTarget.value);
          if (status.kind !== 'sending') setStatus({ kind: 'idle', message: '' });
        }} onKeyDown={onKeyDown} />
      <div className="chat-composer-actions">
        <p className="chat-note" role={status.kind === 'error' ? 'alert' : 'status'}>{status.message}</p>
        <button type="submit" className="accent" disabled={!text.trim() || status.kind === 'sending'}>Отправить</button>
      </div>
    </form>
  );
}

export function AgentChat({ sessionId, chat, model, liveState }: {
  sessionId: string; chat: InsightsChat | null | undefined; model: string; liveState?: LiveState;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<History>({ status: 'loading' });
  const historyId = useId();
  const messagesRef = useRef<HTMLOListElement>(null);
  const chatId = chat?.id;
  const url = chat?.vscodeUrl?.startsWith('vscode://agents/agent-host-session/') ? chat.vscodeUrl : null;
  const modelLabel = modelIdentity(model).label;
  const active = liveState === 'working' || liveState === 'blocked';
  const messageCount = history.status === 'ready' ? history.messages.length : 0;
  const refresh = () => setAttempt((previous) => previous + 1);

  useEffect(() => {
    if (!open || !chatId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ session: sessionId, chat: chatId });
    function fail(message: string) {
      if (!controller.signal.aborted) setHistory({ status: 'error', message });
    }
    async function load() {
      try {
        const response = await fetchInsights(`/history?${query}`, controller.signal);
        if (!response.ok) {
          fail(response.status === 404 ? 'Чат больше не найден в индексе Copilot Insights.'
            : 'Не удалось прочитать чат. Проверьте, доступен ли локальный Copilot Insights.');
          return;
        }
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || !('messages' in data) ||
          !Array.isArray(data.messages) || !data.messages.every(isMessage)) {
          fail('Copilot Insights вернул чат в неизвестном формате.');
          return;
        }
        if (!controller.signal.aborted) setHistory({ status: 'ready', messages: data.messages });
      } catch {
        fail('Не удалось загрузить чат. Повторите запрос.');
      }
    }
    void load();
    return () => controller.abort();
  }, [open, attempt, sessionId, chatId]);

  // While the agent works, new replies keep arriving in the session log.
  useEffect(() => {
    if (!open || !chatId || !active) return;
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [open, chatId, active]);

  useEffect(() => {
    const list = messagesRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messageCount]);

  return (
    <div className="agent-chat">
      <PendingApprovals sessionId={sessionId} active={liveState === 'blocked'} onAnswered={() => { if (open) refresh(); }} />
      <div className="agent-chat-actions" role="group" aria-label="Чат агента">
        <button type="button" disabled={!chatId} aria-expanded={open} aria-controls={historyId}
          onClick={() => { setHistory({ status: 'loading' }); setOpen(!open); }}>
          Чат
        </button>
        {url
          ? <a className="editor-link" href={url} referrerPolicy="no-referrer">
              Открыть в VS Code
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M9 3h4v4M13 3 7 9M7 3H3v10h10V9" />
              </svg>
            </a>
          : <button type="button" disabled>Открыть в VS Code</button>}
      </div>
      {chat === undefined && <p className="chat-note">Чат и переход доступны при подключении к локальному Copilot Insights.</p>}
      {chat === null && <p className="chat-note">Для этой сессии нет чата в индексе Copilot Insights.</p>}
      {chat && !url && <p className="chat-note">Для этого чата нет ссылки на VS Code.</p>}
      <section className="chat-history" id={historyId} aria-label="Чат" hidden={!open}>
        {open && <>
          {history.status === 'loading' ? <p className="chat-note" role="status">Загружаем чат…</p>
            : history.status === 'error' ? <>
                <p className="chat-note" role="alert">{history.message}</p>
                <button type="button" onClick={() => { setHistory({ status: 'loading' }); refresh(); }}>Повторить</button>
              </> : history.messages.length === 0 ? <p className="chat-note">В чате пока нет реплик.</p> : <>
                <h3>Чат</h3>
                <p className="chat-note">Реплик: {history.messages.length}</p>
                <ol className="chat-messages" ref={messagesRef} tabIndex={0} aria-label="Реплики чата">
                  {history.messages.map((message) => {
                    const timestamp = message.timestamp ? Date.parse(message.timestamp) : NaN;
                    const isUser = message.role === 'user';
                    return <li key={message.id} className="chat-message" data-role={message.role}>
                      <span className="chat-avatar" aria-label={isUser ? 'Ваш аватар' : `Модель агента: ${modelLabel}`}>
                        {isUser
                          ? <svg viewBox="0 0 32 32" aria-hidden="true">
                              <circle cx="16" cy="16" r="15" />
                              <circle cx="16" cy="12" r="5" />
                              <path d="M6.5 27c1-5.2 4.5-8 9.5-8s8.5 2.8 9.5 8" />
                            </svg>
                          : <ModelBadge model={model} size={22} />}
                      </span>
                      <article className="chat-bubble">
                        <header>
                          <strong>{isUser ? 'Вы' : 'Copilot'}</strong>
                          {Number.isFinite(timestamp) && <time dateTime={new Date(timestamp).toISOString()}>{formatTime.format(timestamp)}</time>}
                        </header>
                        <p>{message.text}</p>
                      </article>
                    </li>;
                  })}
                </ol>
              </>}
          {chatId && <ChatComposer sessionId={sessionId} onSent={() => setTimeout(refresh, 1500)} />}
        </>}
      </section>
    </div>
  );
}
