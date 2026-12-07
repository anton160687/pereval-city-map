import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

// Talks to the VS Code agent host over its owner-only local endpoint (Agent Host Protocol, JSON-RPC over WebSocket).
type Endpoint = {
  pid: number; protocolVersion: string; connectionToken: string;
  endpoint: { type: string; path: string };
};
type Json = Record<string, unknown>;
type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

export type ApprovalOption = { id: string; label: string; approve: boolean };
export type PendingRequest = {
  id: string; kind: 'toolConfirmation' | 'question' | 'other';
  title: string; tool: string | null; detail: string | null; options: ApprovalOption[];
};

export class AgentHostError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? value : '';
const limit = (value: string, size: number) => value.length > size ? `${value.slice(0, size)}…` : value;
const plainMarkdown = (value: string) => value.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1');
const approveId = '__approve';
const denyId = '__deny';

function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff) return diff;
  }
  return 0;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

class Connection {
  readonly clientId = `pereval-${randomUUID()}`;
  closed = false;
  private nextId = 0;
  private nextClientSeq = 0;
  private readonly waiters = new Map<number, Waiter>();
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data) => {
      let message: unknown;
      try { message = JSON.parse(data.toString()); } catch { return; }
      if (!isObject(message) || typeof message.id !== 'number') return;
      const waiter = this.waiters.get(message.id);
      if (!waiter) return;
      this.waiters.delete(message.id);
      clearTimeout(waiter.timer);
      if (isObject(message.error)) waiter.reject(new Error(text(message.error.message) || 'Agent host request failed'));
      else waiter.resolve(message.result);
    });
    const close = () => {
      this.closed = true;
      for (const waiter of this.waiters.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Agent host connection closed'));
      }
      this.waiters.clear();
    };
    socket.on('close', close);
    socket.on('error', close);
  }

  static open(meta: Endpoint) {
    return new Promise<Connection>((resolve, reject) => {
      const socket = new WebSocket(`ws://localhost/?tkn=${encodeURIComponent(meta.connectionToken)}`, {
        createConnection: () => connect(meta.endpoint.path), handshakeTimeout: 5000,
      });
      socket.once('error', reject);
      socket.once('open', async () => {
        socket.off('error', reject);
        const connection = new Connection(socket);
        try {
          await connection.call('initialize', {
            clientId: connection.clientId, protocolVersions: [meta.protocolVersion],
            clientInfo: { name: 'pereval', title: 'Перевал' },
          });
          resolve(connection);
        } catch (error) {
          connection.close();
          reject(error);
        }
      });
    });
  }

  call(method: string, params: Json, timeout = 10000) {
    if (this.closed) return Promise.reject(new Error('Agent host connection closed'));
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`Agent host request ${method} timed out`));
      }, timeout);
      this.waiters.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params: Json) {
    if (!this.closed) this.socket.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  dispatch(channel: string, action: Json) {
    return this.call('dispatchAction', { channel, clientSeq: ++this.nextClientSeq, action });
  }

  close() {
    this.closed = true;
    this.socket.close();
  }
}

export function createAgentHostBridge(
  agentHostDb = process.env.INSIGHTS_AGENT_HOST_DB ||
    join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'agent-host.db'),
  endpointsDir = process.env.AGENT_HOST_ENDPOINTS ||
    join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Code', 'agent-host', 'local-endpoint', 'entries'),
) {
  let connection: { pid: number; value: Promise<Connection> } | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  function endpoints(): Endpoint[] {
    if (!existsSync(endpointsDir)) return [];
    const result: Endpoint[] = [];
    for (const name of readdirSync(endpointsDir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const meta: unknown = JSON.parse(readFileSync(join(endpointsDir, name), 'utf8'));
        if (isObject(meta) && typeof meta.pid === 'number' && typeof meta.connectionToken === 'string' &&
            typeof meta.protocolVersion === 'string' && isObject(meta.endpoint) && typeof meta.endpoint.path === 'string' &&
            alive(meta.pid)) result.push(meta as Endpoint);
      } catch {
        // Entries are rewritten atomically by VS Code; a broken one is simply skipped.
      }
    }
    return result.sort((a, b) => compareVersions(b.protocolVersion, a.protocolVersion));
  }

  async function host() {
    const [meta] = endpoints();
    if (!meta) throw new AgentHostError(503, 'Агент-хост VS Code не найден. Откройте VS Code с окном Agents.');
    if (connection?.pid === meta.pid) {
      const current = await connection.value.catch(() => undefined);
      if (current && !current.closed) return current;
    }
    const value = Connection.open(meta);
    connection = { pid: meta.pid, value };
    try {
      return await value;
    } catch {
      connection = undefined;
      throw new AgentHostError(503, 'Не удалось подключиться к агент-хосту VS Code.');
    }
  }

  function serialize<T>(task: () => Promise<T>) {
    const result = queue.then(task, task);
    queue = result.catch(() => undefined);
    return result;
  }

  function chatRecord(sessionId: string) {
    if (!existsSync(agentHostDb)) throw new AgentHostError(404, 'База агент-хоста VS Code не найдена.');
    const db = new DatabaseSync(agentHostDb, { readOnly: true });
    try {
      const row = db.prepare(
        'SELECT chat_uri, owner_session_uri FROM chats_v2 WHERE json_extract(provider_data, \'$.sdkSessionId\') = ? ' +
        "ORDER BY COALESCE(tombstoned, 0), chat_uri LIKE 'ahp-chat://default/%' DESC LIMIT 1",
      ).get(sessionId);
      if (!row || typeof row.chat_uri !== 'string' || typeof row.owner_session_uri !== 'string') {
        throw new AgentHostError(404, 'Этот чат не открыт в агент-хосте VS Code.');
      }
      return { chat: row.chat_uri, owner: row.owner_session_uri };
    } finally {
      db.close();
    }
  }

  async function snapshot(client: Connection, channel: string) {
    const result = await client.call('subscribe', { channel }).catch(() => {
      throw new AgentHostError(404, 'Агент-хост VS Code не нашёл этот чат.');
    });
    const state = isObject(result) && isObject(result.snapshot) ? result.snapshot.state : undefined;
    if (!isObject(state)) {
      client.notify('unsubscribe', { channel });
      throw new AgentHostError(502, 'Агент-хост вернул состояние в неизвестном формате.');
    }
    return state;
  }

  async function withChannel<T>(client: Connection, channel: string, task: (state: Json) => Promise<T>) {
    const state = await snapshot(client, channel);
    try {
      return await task(state);
    } finally {
      client.notify('unsubscribe', { channel });
    }
  }

  // Map the SDK session (events.jsonl folder) to the protocol's session and chat channels.
  async function resolve(client: Connection, sessionId: string) {
    const record = chatRecord(sessionId);
    const uuid = record.owner.slice(record.owner.indexOf(':') + 1).replace(/^\/+/, '');
    const candidates = [record.owner, `ahp-session:/${uuid}`];
    let session: Json | undefined;
    let channel = '';
    for (const candidate of candidates) {
      try {
        session = await withChannel(client, candidate, async (state) => state);
        channel = candidate;
        break;
      } catch (error) {
        if (!(error instanceof AgentHostError) || error.status !== 404) throw error;
      }
    }
    if (!session) throw new AgentHostError(404, 'Агент-хост VS Code не нашёл сессию этого чата.');
    const chats = Array.isArray(session.chats) ? session.chats.filter(isObject).map((chat) => text(chat.resource)) : [];
    const chat = chats.includes(record.chat) ? record.chat : text(session.defaultChat);
    if (!chat) throw new AgentHostError(404, 'У сессии нет активного чата.');
    return { session, sessionChannel: channel, chat };
  }

  function describe(request: Json): PendingRequest | null {
    const id = text(request.id);
    if (!id) return null;
    const toolCall = isObject(request.toolCall) ? request.toolCall : undefined;
    if (request.kind === 'toolConfirmation' && toolCall) {
      const title = isObject(toolCall.confirmationTitle) ? text(toolCall.confirmationTitle.markdown) : text(toolCall.confirmationTitle);
      let detail = text(toolCall.toolInput);
      try {
        const input: unknown = JSON.parse(detail);
        if (isObject(input) && typeof input.command === 'string') detail = input.command;
      } catch {
        // Non-JSON tool input is shown as is.
      }
      const options = Array.isArray(toolCall.options) && toolCall.status === 'pending-confirmation'
        ? toolCall.options.filter(isObject).map((option) => ({
            id: text(option.id), label: text(option.label) || text(option.id), approve: option.kind === 'approve',
          })).filter((option) => option.id)
        : [];
      return {
        id, kind: 'toolConfirmation',
        title: limit(plainMarkdown(title || text(toolCall.invocationMessage) || text(toolCall.displayName)), 500),
        tool: text(toolCall.displayName) || text(toolCall.toolName) || null,
        detail: detail ? limit(detail, 4000) : null,
        options: options.length ? options : [
          { id: approveId, label: 'Разрешить', approve: true }, { id: denyId, label: 'Отклонить', approve: false },
        ],
      };
    }
    const inner = isObject(request.request) ? request.request : undefined;
    const question = inner ? text(inner.message) || text(inner.title) || text(inner.question) : '';
    return {
      id, kind: request.kind === 'chatInput' ? 'question' : 'other',
      title: limit(question || (request.kind === 'chatInput' ? 'Агент задаёт вопрос.' : 'Агент ждёт действия в VS Code.'), 1000),
      tool: null, detail: null, options: [],
    };
  }

  function pendingFor(session: Json, chat: string) {
    const requests = Array.isArray(session.inputNeeded) ? session.inputNeeded.filter(isObject) : [];
    return requests.filter((request) => !request.chat || request.chat === chat);
  }

  return {
    pending(sessionId: string) {
      return serialize(async () => {
        const client = await host();
        const { session, chat } = await resolve(client, sessionId);
        return pendingFor(session, chat).map(describe).filter((request) => request !== null);
      });
    },

    respond(sessionId: string, requestId: string, optionId: string) {
      return serialize(async () => {
        const client = await host();
        const { session, chat } = await resolve(client, sessionId);
        const request = pendingFor(session, chat).find((item) => item.id === requestId);
        const toolCall = request && isObject(request.toolCall) ? request.toolCall : undefined;
        if (!request || request.kind !== 'toolConfirmation' || !toolCall || toolCall.status !== 'pending-confirmation') {
          throw new AgentHostError(409, 'Запрос уже обработан или ждёт ответа только в VS Code.');
        }
        const offered = Array.isArray(toolCall.options) ? toolCall.options.filter(isObject) : [];
        const option = offered.find((item) => item.id === optionId);
        if (offered.length ? !option : optionId !== approveId && optionId !== denyId) {
          throw new AgentHostError(400, 'Такого варианта ответа нет.');
        }
        const approved = option ? option.kind === 'approve' : optionId === approveId;
        const _meta = { 'agentHost.permissionDecisionSource': 'human_response' };
        const common = {
          type: 'chat/toolCallConfirmed', turnId: text(request.turnId), toolCallId: text(toolCall.toolCallId), _meta,
          ...option ? { selectedOptionId: optionId } : {},
        };
        const channel = text(request.chat) || chat;
        await withChannel(client, channel, () => client.dispatch(channel, approved
          ? { ...common, approved: true, confirmed: 'user-action' }
          : { ...common, approved: false, reason: 'denied' }));
        return { approved };
      });
    },

    send(sessionId: string, message: string) {
      return serialize(async () => {
        const client = await host();
        const { chat } = await resolve(client, sessionId);
        return withChannel(client, chat, async (state) => {
          if (state.interactivity !== undefined && state.interactivity !== 'full') {
            throw new AgentHostError(409, 'В этот чат нельзя писать: он открыт только для чтения.');
          }
          const busy = Boolean(state.activeTurn || state.steeringMessage ||
            (Array.isArray(state.queuedMessages) && state.queuedMessages.length));
          const id = randomUUID();
          const payload = { text: message, origin: { kind: 'user' } };
          await client.dispatch(chat, busy
            ? { type: 'chat/pendingMessageSet', id, kind: 'queued', message: payload }
            : { type: 'chat/turnStarted', turnId: id, startedAt: new Date().toISOString(), message: payload });
          return { queued: busy };
        });
      });
    },
  };
}
