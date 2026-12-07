import { useEffect, useReducer, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentChat } from './AgentChat.tsx';
import { fetchInsights } from './insightsApi.ts';
import { localFeedUrl, mergeLocalActivity, projectLiveWorld, subscribeToLiveFeed } from './liveInsights.ts';
import type { LocalActivity } from './traffic.ts';
import type { FeedStatus, LiveWorld } from './liveInsights.ts';
import { ModelBadge, Person, SettlementMap } from './Map.tsx';
import { modelIdentity } from './modelIdentity.ts';
import {
  advance, agentActivity, applyInsights, copilotActivity, createSimulation, currentProject, defaultInsights,
  destination, isWorking, projectActivity, reconcileInsights, stationKinds,
} from './simulation.ts';
import type { Agent, Connection, Insights, Project, Simulation, StationKind } from './simulation.ts';
import './styles.css';

type Session = { simulation: Simulation; insights: Insights; base: Insights; activity: LocalActivity | null; feed: FeedStatus };
type Action = { type: 'tick' } |
  { type: 'insights'; data: Insights } | { type: 'feed'; status: FeedStatus } |
  { type: 'world'; world: LiveWorld; snapshot: boolean } |
  { type: 'activity'; data: LocalActivity | null };
const initialNotice = 'В здании комнаты соответствуют объектам работы, а каждый человечек — отдельному чату. Нажмите на здание, агента, дорогу или станцию, чтобы узнать подробности.';
const statusNames = { moving: 'В пути', visiting: 'На станции', blocked: 'Нет маршрута' } as const;
const roadKinds = { highway: 'Двустороннее шоссе', road: 'Двусторонняя дорога', oneway: 'Односторонняя дорога' } as const;
const featureKinds = new Map([
  ['plant', 'Завод'], ['factory', 'Фабрика'], ['workshop', 'Мастерская'], ['shed', 'Сарай'], ['bench', 'Верстак'],
]);
const feedLabels: Record<FeedStatus, string> = {
  offline: 'Лента не подключена',
  connecting: 'Подключение к Copilot Insights…',
  live: 'Лента подключена',
  retrying: 'Связь потеряна · переподключение…',
  error: 'Нет доступа к ленте. Включите её в VS Code и скопируйте адрес заново.',
};
const feedAddressKey = 'pereval.liveFeedAddress';
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat('ru-RU');
const compactFormat = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const formatDate = (value: string | null, format = dateFormat) => value ? format.format(new Date(value)) : 'нет данных';

function savedFeedUrl() {
  try {
    const saved = localStorage.getItem(feedAddressKey);
    return saved ? localFeedUrl(saved) : '';
  } catch {
    try { localStorage.removeItem(feedAddressKey); } catch { /* storage unavailable */ }
    return '';
  }
}

function newSession(): Session {
  return { simulation: createSimulation(defaultInsights), insights: defaultInsights,
    base: defaultInsights, activity: null, feed: 'offline' };
}

function reduce(session: Session, action: Action): Session {
  switch (action.type) {
    case 'insights': {
      const base = session.base.source === 'sse'
        ? { ...session.base, external: action.data.external } : action.data;
      const insights = mergeLocalActivity(base, session.activity);
      return { ...session, base, insights, simulation: reconcileInsights(session.simulation, insights) };
    }
    case 'feed': return { ...session, feed: action.status };
    case 'world': {
      const base = projectLiveWorld(action.world, session.base);
      const insights = mergeLocalActivity(base, session.activity);
      return { ...session, base, insights, feed: 'live', simulation: action.snapshot
        ? reconcileInsights(session.simulation, insights) : applyInsights(session.simulation, insights) };
    }
    case 'activity': {
      const insights = mergeLocalActivity(session.base, action.data);
      return { ...session, insights, activity: action.data, simulation: reconcileInsights(session.simulation, insights) };
    }
    case 'tick':
      if ((session.feed !== 'live' && !session.activity) ||
          !session.simulation.agents.some((agent) => isWorking(agent) || agent.status === 'moving')) return session;
      return { ...session, simulation: advance(session.simulation, isWorking) };
  }
}

function ConnectionDetails({ connection }: { connection: Connection }) {
  return (
    <div className="inspector-content project-details">
      <header className="project-heading">
        <h2>{connection.name}</h2>
        <span>Copilot Insights</span>
      </header>
      <dl className="project-metrics">
        <div><dt>Тип дороги</dt><dd>{roadKinds[connection.kind]}</dd></div>
        <div><dt>Направление</dt><dd>{connection.direction === 'both' ? 'Туда и обратно' : 'Только внутрь'}</dd></div>
        <div><dt>Трафик</dt><dd>{numberFormat.format(connection.traffic)} {connection.trafficUnit}</dd></div>
        <div><dt>Ведёт к</dt><dd>Джарвис</dd></div>
      </dl>
      <details className="help-disclosure connection-help">
        <summary aria-label={`Подсказка: ${connection.name}`}>?</summary>
        <p className="station-purpose">{connection.meaning}</p>
      </details>
    </div>
  );
}

function ProjectDetails({ simulation, project, station, onSelectStation, onSelectConnection }: {
  simulation: Simulation; project: Project; station: StationKind | null;
  onSelectStation: (kind: StationKind) => void; onSelectConnection: (id: string) => void;
}) {
  const { residents } = projectActivity(simulation, project.id);

  return (
    <div className="inspector-content project-details">
      <header className="project-heading">
        <h2><span className="project-swatch" style={{ backgroundColor: project.color }} aria-hidden="true" />{project.name}</h2>
        <span>Copilot Insights</span>
      </header>
      <dl className="project-metrics">
        <div><dt>Создан</dt><dd>{project.createdOn ? <time dateTime={project.createdOn}>{formatDate(project.createdOn)}</time> : 'нет данных'}</dd></div>
        <div><dt>Тип проекта</dt><dd>{project.type}</dd></div>
        <div><dt>Потрачено токенов</dt><dd title={numberFormat.format(project.tokensSpent)}>{compactFormat.format(project.tokensSpent)}</dd></div>
        <div><dt>Прибыль в месяц</dt><dd>{project.profitPerMonthRub === null ? 'нет данных' : numberFormat.format(project.profitPerMonthRub)}</dd></div>
        <div><dt>Роль</dt><dd>{project.role}</dd></div>
        <div><dt>Агенты-резиденты</dt><dd>{residents.length}</dd></div>
        <div><dt>Сессий Copilot</dt><dd>{project.sessions}</dd></div>
        <div><dt>Строк добавлено</dt><dd>{numberFormat.format(project.linesAdded)}</dd></div>
        <div><dt>Последняя активность</dt><dd>{formatDate(project.lastActive, timeFormat)}</dd></div>
      </dl>
      {project.kind === 'capitol' && (
        <section className="stations" aria-labelledby="links-title">
          <h3 id="links-title">Связь с внешним миром</h3>
          <div className="station-list" role="group" aria-label="Внешние дороги">
            {simulation.connections.map((connection) => (
              <button type="button" key={connection.id} onClick={() => onSelectConnection(connection.id)}>
                {connection.name} · {roadKinds[connection.kind].toLowerCase()}
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="stations" aria-labelledby="stations-title">
        <div className="stations-heading">
          <h3 id="stations-title">Внутри здания</h3>
          <details className="help-disclosure station-help">
            <summary aria-label="Подсказка о станции">?</summary>
            <p className="station-purpose">{station ? stationKinds[station].purpose
              : 'Выберите предмет, чтобы узнать, какую работу он обозначает.'}</p>
          </details>
        </div>
        <div className="station-list" role="group" aria-label="Станции проекта">
          {project.stations.map((kind) => (
            <button type="button" key={kind} aria-pressed={station === kind} onClick={() => onSelectStation(kind)}>
              {stationKinds[kind].name}
            </button>
          ))}
        </div>
      </section>
      {project.features.length > 0 && (
        <section className="stations feature-section" aria-labelledby="features-title">
          <h3 id="features-title">Объекты проекта · {project.features.length}</h3>
          <ul className="feature-list">
            {project.features.map((feature) => (
              <li key={feature.id}>
                <strong>{feature.label}</strong>
                <span>{featureKinds.get(feature.tier) ?? feature.tier} · {compactFormat.format(feature.tokens)} токенов</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function AgentDetails({ simulation, agent, now, connected }: { simulation: Simulation; agent: Agent; now: number; connected: boolean }) {
  const activity = agentActivity(agent, now, false);
  const { session } = agent;
  return <section className="character-details" aria-label={`Карточка агента ${agent.name}`}>
    <header className="character-heading">
      <svg viewBox="-16 -34 32 40" width="56" height="70" aria-hidden="true"><Person color={agent.color} detailed /></svg>
      <div>
        <h2>{agent.name}</h2>
        <p className="character-model"><ModelBadge model={agent.role} />{modelIdentity(agent.role).label}</p>
        <p>{simulation.buildings.find((item) => item.id === agent.homeProjectId)?.name}</p>
      </div>
    </header>
    <p className="character-task" title={session.title}>{session.title || 'Без названия'}</p>
    <AgentChat key={`${session.id}:${session.chat?.id ?? ''}`} sessionId={session.id} chat={session.chat} model={agent.role} liveState={session.liveState} />
    <dl className="project-metrics">
      <div><dt>Статус</dt><dd>{activity ? <>
        <span className="status-chip" data-live={connected && activity.live}>{activity.label}</span>
        {connected ? ' · Copilot' : ' · снимок'}
      </> : 'Нет недавней активности'}</dd></div>
      <div><dt>Вызовов инструментов</dt><dd>{session.toolCalls === null ? 'нет данных' : numberFormat.format(session.toolCalls)}</dd></div>
      <div><dt>Запросов к модели</dt><dd>{numberFormat.format(session.requests)}</dd></div>
      <div><dt>Токенов</dt><dd title={numberFormat.format(session.tokens)}>{compactFormat.format(session.tokens)}</dd></div>
      <div><dt>Последнее действие Copilot</dt><dd>{copilotActivity(session)}{session.lastTool ? ` (${session.lastTool})` : ''}</dd></div>
      {session.feature && <div><dt>Объект работы</dt><dd>{session.feature}</dd></div>}
      {session.liveState && <>
        <div><dt>Где находится</dt><dd>{currentProject(simulation, agent)?.name ?? 'На дороге'}</dd></div>
        <div><dt>Назначение</dt><dd>{destination(simulation, agent).name} · {stationKinds[agent.itinerary[agent.destinationIndex].station].name}</dd></div>
      </>}
      <div><dt>Сессия обновлена</dt><dd>{formatDate(session.updatedAt, timeFormat)}</dd></div>
    </dl>
    <h3>Навыки</h3>
    <p className="character-skills">{agent.skills.join(' · ') || 'нет данных'}</p>
    {session.liveState && <p className="demo-note">Только работающие чаты отправляются в путь; остановившийся доходит до станции и ждёт там. Без связи с лентой показан последний снимок.</p>}
  </section>;
}

function App() {
  const [session, dispatch] = useReducer(reduce, undefined, newSession);
  const [panel, setPanel] = useState<'agents' | 'project'>('project');
  const [projectSelection, setProjectSelection] = useState<{ id: string; station: StationKind | null }>({
    id: 'jarvis', station: null,
  });
  const [hasSelection, setHasSelection] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [focusRevision, setFocusRevision] = useState(0);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [addressInput, setAddressInput] = useState(savedFeedUrl);
  const [feedAddress, setFeedAddress] = useState<{ url: string } | null>(() => addressInput ? { url: addressInput } : null);
  const [addressError, setAddressError] = useState('');
  const [activityError, setActivityError] = useState('');
  const { simulation } = session;
  const connected = session.feed === 'live' || session.activity !== null;
  const feedActive = feedAddress !== null && session.feed !== 'error';
  const feedAction = feedActive ? 'Отключить ленту' : 'Подключить';
  const showRoutes = connected;
  const workingAgents = connected ? simulation.agents.filter(isWorking) : [];
  const working = workingAgents.length;
  const waitingAgents = connected ? simulation.agents.filter((agent) => agent.session.liveState === 'blocked') : [];
  const project = simulation.buildings.find((item) => item.id === projectSelection.id) ?? simulation.buildings[0];
  const { residents } = projectActivity(simulation, project.id);
  const selected = residents.find((agent) => agent.id === selectedId) ?? null;
  const blocked = residents.filter((agent) => agent.status === 'blocked').length;
  const connection = simulation.connections.find((item) => item.id === connectionId) ?? null;

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const response = await fetchInsights();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as Insights;
        if (!cancelled && Array.isArray(data.sessions)) dispatch({ type: 'insights', data });
      } catch (error) {
        if (!cancelled) console.warn('Copilot Insights: индекс недоступен, показан снимок.', error);
      }
    }
    refresh();
    const timer = setInterval(refresh, 15000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { cancelled = true; clearInterval(timer); clearInterval(clock); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pending = false;
    async function refreshActivity() {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch('/api/insights/activity', { headers: { 'X-Jarvis-Local': '1' }, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: LocalActivity = await response.json();
        if (!Array.isArray(data.sessions) || !Number.isFinite(Date.parse(data.generatedAt))) {
          throw new Error('Invalid local activity snapshot');
        }
        if (!cancelled) {
          dispatch({ type: 'activity', data });
          setActivityError('');
        }
      } catch (error) {
        if (!cancelled) {
          console.warn('Copilot: локальные события недоступны', error);
          dispatch({ type: 'activity', data: null });
          setActivityError('Локальные события недоступны. Для живой активности запустите npm run dev.');
        }
      } finally { pending = false; }
    }
    refreshActivity();
    const timer = setInterval(refreshActivity, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!feedAddress) return;
    dispatch({ type: 'feed', status: 'connecting' });
    return subscribeToLiveFeed(feedAddress.url,
      (status) => dispatch({ type: 'feed', status }),
      (world, snapshot) => dispatch({ type: 'world', world, snapshot }));
  }, [feedAddress]);

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), 700);
    return () => clearInterval(timer);
  }, [working > 0]);

  function selectProject(id: string, station: StationKind | null = null) {
    setProjectSelection({ id, station });
    setConnectionId(null);
    setSelectedId('');
    setHasSelection(true);
    setPanel('project');
  }

  function selectMapAgent(agent: Agent) {
    if (agent.homeProjectId !== project.id) {
      setProjectSelection({ id: agent.homeProjectId, station: null });
    }
    setConnectionId(null);
    setSelectedId(agent.id);
    setHasSelection(true);
    setFocusRevision((revision) => revision + 1);
    setPanel('agents');
  }

  function clearMapSelection() {
    setConnectionId(null);
    setSelectedId('');
    setHasSelection(false);
  }

  return (
    <main className="app">
      <header className="masthead">
        <div className="brand">
          <div>
            <h1>Перевал</h1>
            <div className="brand-summary">
              <p>Чатов: {numberFormat.format(simulation.agents.length)}{connected ? ` · В работе: ${numberFormat.format(working)}` : ' · снимок'}</p>
              {workingAgents.map((agent) => (
                <button key={agent.id} className="active-agent" type="button"
                  aria-label={`Показать работающего агента: ${agent.name}`} title={agent.session.title || undefined}
                  onClick={() => selectMapAgent(agent)}>
                  <svg viewBox="-12 -32 24 38" width="16" height="24" aria-hidden="true">
                    <Person color={agent.color} detailed />
                  </svg>
                  <span>{agent.name}</span>
                </button>
              ))}
              {waitingAgents.map((agent) => (
                <button key={agent.id} className="active-agent waiting-agent" type="button"
                  aria-label={`Агент ждёт разрешения: ${agent.name}`} title={agent.session.title || undefined}
                  onClick={() => selectMapAgent(agent)}>
                  <span className="waiting-mark" aria-hidden="true">!</span>
                  <svg viewBox="-12 -32 24 38" width="16" height="24" aria-hidden="true">
                    <Person color={agent.color} detailed />
                  </svg>
                  <span>{agent.name}: ждёт ответа</span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="feed-control" data-editing={!feedActive}>
          {addressError && <p role="alert" data-feed="error">{addressError}</p>}
          <form onSubmit={(event) => {
            event.preventDefault();
            if (feedActive) return;
            let url: string;
            try {
              url = localFeedUrl(addressInput);
            } catch {
              setAddressError('Нужен локальный адрес /events. Скопируйте его из Copilot Insights.');
              return;
            }
            setAddressInput(url);
            setAddressError('');
            try {
              localStorage.setItem(feedAddressKey, url);
            } catch {
              setAddressError('Адрес не сохранён: хранилище браузера недоступно. Подключение продолжается.');
            }
            setFeedAddress({ url });
          }}>
            {!feedActive && <input type="password" name="address" aria-label="Адрес живой ленты"
              placeholder="Адрес из Copilot Insights"
              autoComplete="off" spellCheck={false} required
              value={addressInput} aria-invalid={addressError ? true : undefined} onChange={(event) => {
                const value = event.currentTarget.value;
                setAddressInput(value);
                setAddressError('');
                if (!value) {
                  try {
                    localStorage.removeItem(feedAddressKey);
                  } catch {
                    setAddressError('Не удалось удалить сохранённый адрес: хранилище браузера недоступно.');
                  }
                }
              }} />}
            <button className="feed-toggle" data-feed={session.feed}
              type={feedActive ? 'button' : 'submit'} aria-label={feedAction}
              aria-describedby="feed-action-tooltip" onClick={feedActive ? () => {
              setAddressError('');
              try {
                localStorage.removeItem(feedAddressKey);
              } catch {
                setAddressError('Не удалось удалить сохранённый адрес: хранилище браузера недоступно.');
              }
              setAddressInput('');
              setFeedAddress(null);
              dispatch({ type: 'feed', status: 'offline' });
            } : undefined}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {session.feed === 'live' ? <>
                  <path d="M7 3v4m6-4v4M5 7h10v3a5 5 0 0 1-10 0V7zm5 8v6m6-4 2 2 4-5" />
                </> : session.feed === 'connecting' ? <>
                  <path d="M7 3v4m6-4v4M5 7h10v3a5 5 0 0 1-10 0V7zm5 8v6" />
                  <circle cx="18" cy="17" r="4" /><path d="M18 15v2l2 1" />
                </> : session.feed === 'retrying' ? <>
                  <path d="M7 3v4m6-4v4M5 7h10v3a5 5 0 0 1-10 0V7zm5 8v6m7-8h4V9m0 4a4 4 0 1 0 1 5" />
                </> : session.feed === 'error' ? <>
                  <path d="M7 3v4m6-4v4M5 7h10v3a5 5 0 0 1-10 0V7zm5 8v6m10-9v4m0 4h.01" />
                </> : <>
                  <path d="m3 3 4 4m2 0 3 3m-8 0 6-6 3 3a4.2 4.2 0 0 1-6 6l-3-3zm11 4 5 5m-8-3 3-3m3 3-3 3m-4-1 3 3 6-6-3-3" />
                </>}
              </svg>
              <span className="feed-tooltip" role="tooltip" id="feed-action-tooltip">{feedAction}</span>
            </button>
          </form>
        </div>
        <details className="help-disclosure map-help">
          <summary aria-label="Подсказка по карте">?</summary>
          <div className="map-help-content">
            <p>{initialNotice}</p>
            <p role="status" data-feed={addressError ? 'error' : session.feed}>{addressError || feedLabels[session.feed]}</p>
            <p role={activityError ? 'alert' : 'status'} data-feed={activityError ? 'error' : session.activity ? 'live' : 'connecting'}>
              {activityError || (session.activity ? 'События VS Code · обновление каждые 2 с' : 'Подключение к локальным событиям VS Code…')}
            </p>
          </div>
        </details>
      </header>

      <div className="workspace">
        <section className="map-panel" aria-labelledby="map-title">
          <SettlementMap simulation={simulation} selected={panel === 'agents' ? selected : null} showRoutes={showRoutes} connected={connected}
            projectId={hasSelection && panel === 'project' && !connection ? project.id : null} station={projectSelection.station}
            connectionId={panel === 'project' ? connectionId : null} now={now} focusRevision={focusRevision}
            onSelectConnection={(id) => { setConnectionId(id); setHasSelection(true); setPanel('project'); }}
            onSelectProject={selectProject}
            onSelectAgent={selectMapAgent}
            onBackgroundClick={clearMapSelection} />
        </section>

        <aside className="inspector" aria-label="Проекты и агенты">
          <div className="panel-head inspector-switch" role="group" aria-label="Данные поселения">
            <button type="button" aria-pressed={panel === 'project'} onClick={() => setPanel('project')}>Проект</button>
            <button type="button" aria-pressed={panel === 'agents'} onClick={() => setPanel('agents')}>Агенты</button>
            <select aria-label="Выбрать проект" value={project.id} onChange={(event) => {
              setProjectSelection({ id: event.target.value, station: null });
              setConnectionId(null);
              setSelectedId('');
              setHasSelection(true);
            }}>
              {simulation.buildings.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          {panel === 'agents' ? (
            <div className="inspector-content agents">
              <p className="agent-summary">{project.name} · {residents.length}{showRoutes && blocked > 0 && <span>{blocked} без маршрута</span>}</p>
              {selected ? <AgentDetails simulation={simulation} agent={selected} now={now} connected={connected} />
                : <p className="station-activity">За этим проектом пока не закреплены агенты.</p>}
              <ul>
                {residents.map((agent) => {
                  const activity = agentActivity(agent, now, false);
                  return <li key={agent.id}>
                    <button className="agent-card" type="button" aria-pressed={agent.id === selected?.id}
                      onClick={() => setSelectedId(agent.id)}>
                      <svg viewBox="-12 -32 24 38" width="24" height="38" aria-hidden="true"><Person color={agent.color} /></svg>
                      <span className="agent-details">
                        <strong>{agent.session.liveState ? agent.session.title || agent.name : agent.name}</strong>
                        {showRoutes && <span>{agent.name} · {stationKinds[agent.itinerary[agent.destinationIndex].station].name}</span>}
                      </span>
                      {activity && <span className="agent-state" data-status={showRoutes ? agent.status : undefined}
                        title={showRoutes ? statusNames[agent.status] : undefined}>{activity.label}</span>}
                    </button>
                  </li>;
                })}
              </ul>
              <details className="help-disclosure legend-disclosure">
                <summary aria-label="Подсказка: как читать карту">?</summary>
                <div className="legend">
                  <h2>Как читать карту</h2>
                  <p>Один чат Copilot — один агент. Число рядом с фигуркой означает, что несколько чатов стоят в одной точке: их можно выбрать в списке проекта. Без работы или связи с лентой персонажи остаются на месте.</p>
                  <p className="credits">Капитолий: Lorc, game-icons.net (CC BY 3.0). Асфальт и машины: Kenney Racing Pack (CC0).</p>
                </div>
              </details>
            </div>
          ) : connection && hasSelection ? (
            <ConnectionDetails connection={connection} />
          ) : hasSelection ? (
            <ProjectDetails simulation={simulation} project={project} station={projectSelection.station}
              onSelectStation={(kind) => selectProject(project.id, kind)} onSelectConnection={setConnectionId} />
          ) : null}
        </aside>
      </div>
    </main>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing application root');
createRoot(container).render(<App />);
