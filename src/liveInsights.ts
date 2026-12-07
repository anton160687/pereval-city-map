import type { Insights, InsightsSession, LiveState } from './simulation.ts';
import { trafficChannel } from './traffic.ts';
import type { LocalActivity } from './traffic.ts';

type Runtime = {
  id: string;
  state: LiveState;
  archived: boolean;
  tool: string | null;
  toolRunning: boolean;
  lastActivity: string | null;
};
type Chat = Runtime & {
  sessionId: string; district: string; title: string; model: string | null; sessionUri: string | null;
  updatedAt: string | null; createdAt: string | null; tokens: number; requests: number;
  adds: number; files: number; objectLabel: string | null;
  subagent?: boolean;
};
type District = { id: string; label: string; sessions: number; lastSeen: string | null; tokens: number };
type Feature = { id: string; district: string; label: string; tokens: number; tier: string };
export type LiveWorld = {
  protocol: 1; revision: number; generatedAt: string;
  agents: Chat[]; districts: District[]; objects: Feature[];
};
type LivePatch = Pick<LiveWorld, 'protocol' | 'revision' | 'generatedAt'> & { agents: Runtime[] };
export type FeedStatus = 'offline' | 'connecting' | 'live' | 'retrying' | 'error';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isText = (value: unknown) => typeof value === 'string';
const nullableText = (value: unknown) => value === null || isText(value);
const isCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isStamp = (value: unknown) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
const isList = (value: unknown, isItem: (item: unknown) => boolean) => Array.isArray(value) && value.every(isItem);
const isRuntime = (value: unknown) => isRecord(value) && isText(value.id) &&
  (value.state === 'working' || value.state === 'blocked' || value.state === 'standing' || value.state === 'sleeping') &&
  typeof value.archived === 'boolean' && nullableText(value.tool) &&
  typeof value.toolRunning === 'boolean' && isStamp(value.lastActivity);
const isChat = (value: unknown) => isRuntime(value) && isRecord(value) && isText(value.sessionId) &&
  isText(value.district) && isText(value.title) && nullableText(value.model) && nullableText(value.sessionUri) &&
  isStamp(value.updatedAt) && isStamp(value.createdAt) && isCount(value.tokens) && isCount(value.requests) &&
  isCount(value.adds) && isCount(value.files) && nullableText(value.objectLabel);
const isDistrict = (value: unknown) => isRecord(value) && isText(value.id) && isText(value.label) &&
  isCount(value.sessions) && isStamp(value.lastSeen) && isCount(value.tokens);
const isFeature = (value: unknown) => isRecord(value) && isText(value.id) && isText(value.district) &&
  isText(value.label) && isCount(value.tokens) && isText(value.tier);
const hasEnvelope = (value: unknown): value is Record<string, unknown> => isRecord(value) && value.protocol === 1 &&
  isCount(value.revision) && typeof value.generatedAt === 'string' && isStamp(value.generatedAt);
const isSnapshot = (value: unknown): value is LiveWorld => hasEnvelope(value) &&
  isList(value.agents, isChat) && isList(value.districts, isDistrict) && isList(value.objects, isFeature);
const isPatch = (value: unknown): value is LivePatch => hasEnvelope(value) && isList(value.agents, isRuntime);

export function localFeedUrl(input: string) {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/events' || url.username || url.password || url.hash) {
    throw new Error('Вставьте локальный HTTP-адрес /events из Copilot Insights.');
  }
  return url.href;
}

export function applyLivePatch(world: LiveWorld, patch: LivePatch): LiveWorld {
  if (patch.revision <= world.revision) return world;
  if (patch.revision !== world.revision + 1) throw new Error('Live feed revision gap');
  const changes = new Map(patch.agents.map((agent) => [agent.id, agent]));
  const agents = world.agents.map((agent) => {
    const change = changes.get(agent.id);
    if (!change) return agent;
    changes.delete(agent.id);
    const { state, archived, tool, toolRunning, lastActivity } = change;
    return { ...agent, state, archived, tool, toolRunning, lastActivity };
  });
  if (changes.size) throw new Error('Live patch references a chat outside the snapshot');
  return { ...world, revision: patch.revision, generatedAt: patch.generatedAt, agents };
}

export function subscribeToLiveFeed(url: string, onStatus: (status: FeedStatus) => void,
  onWorld: (world: LiveWorld, snapshot: boolean) => void) {
  let source: EventSource;
  let world: LiveWorld | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  let reconnect: ReturnType<typeof setTimeout>;

  function watchHeartbeat() {
    clearTimeout(timeout);
    timeout = setTimeout(restart, 35_000);
  }

  function restart() {
    source.close();
    clearTimeout(timeout);
    onStatus('retrying');
    reconnect = setTimeout(connect, 2000);
  }

  function connect() {
    world = undefined;
    source = new EventSource(url);
    watchHeartbeat();
    source.onopen = watchHeartbeat;
    source.onerror = () => {
      world = undefined;
      if (source.readyState === EventSource.CLOSED) {
        clearTimeout(timeout);
        onStatus('error');
      } else {
        onStatus('retrying');
      }
    };
    source.addEventListener('ping', watchHeartbeat);
    source.addEventListener('snapshot', (event: MessageEvent<string>) => {
      try {
        const payload: unknown = JSON.parse(event.data);
        if (!isSnapshot(payload)) throw new Error('Invalid live snapshot');
        world = payload;
        watchHeartbeat();
        onWorld(world, true);
      } catch (error) {
        console.warn('Copilot Insights: снимок отклонён', error instanceof SyntaxError ? error.name : error);
        restart();
      }
    });
    source.addEventListener('patch', (event: MessageEvent<string>) => {
      try {
        const payload: unknown = JSON.parse(event.data);
        if (!world || !isPatch(payload)) throw new Error('Invalid live patch');
        const next = applyLivePatch(world, payload);
        watchHeartbeat();
        if (next !== world) onWorld(next, false);
        world = next;
      } catch (error) {
        console.warn('Copilot Insights: патч отклонён', error instanceof SyntaxError ? error.name : error);
        restart();
      }
    });
  }

  connect();
  return () => { source.close(); clearTimeout(timeout); clearTimeout(reconnect); };
}

export function vscodeChatUrl(uri: string | null, chat: string) {
  const owner = /^[a-z][a-z0-9+.-]*:\/+([A-Za-z0-9._~-]+)$/.exec(uri ?? '')?.[1];
  if (!owner || owner === '.' || owner === '..' || !chat.startsWith('ahp-chat://')) return null;
  const base = `vscode://agents/agent-host-session/ahp-session/${owner}`;
  if (chat.startsWith('ahp-chat://default/')) return base;
  const escaped = encodeURIComponent(chat).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${base}/chat/${encodeURIComponent(escaped)}`;
}

export function projectLiveWorld(world: LiveWorld, previous: Insights): Insights {
  const previousChats = new Map(previous.sessions.flatMap((session) => session.chat ? [[session.chat.id, session]] : []));
  const aliases = new Map(world.districts.map(({ id, label }) => [id, label === '(без проекта)' ? 'jarvis' : label]));
  const byProject = new Map<string, Chat[]>();
  const features = new Map<string, Feature[]>();
  for (const chat of world.agents) {
    const key = aliases.get(chat.district) ?? 'jarvis';
    const group = byProject.get(key);
    if (group) group.push(chat);
    else byProject.set(key, [chat]);
  }
  for (const feature of world.objects) {
    const key = aliases.get(feature.district) ?? 'jarvis';
    const group = features.get(key);
    if (group) group.push(feature);
    else features.set(key, [feature]);
  }

  const projects = new Map<string, Insights['projects'][number]>();
  for (const district of world.districts) {
    const key = aliases.get(district.id) ?? 'jarvis';
    const old = projects.get(key);
    projects.set(key, {
      key, name: key === 'jarvis' ? 'Джарвис' : district.label,
      sessions: (old?.sessions ?? 0) + district.sessions, tokens: (old?.tokens ?? 0) + district.tokens,
      firstSeen: null,
      lastSeen: old?.lastSeen && (!district.lastSeen || old.lastSeen > district.lastSeen) ? old.lastSeen : district.lastSeen,
      linesAdded: 0, files: 0, requests: 0, features: features.get(key) ?? [],
    });
  }
  for (const [key, project] of projects) {
    for (const chat of byProject.get(key) ?? []) {
      if (chat.createdAt && (!project.firstSeen || chat.createdAt < project.firstSeen)) project.firstSeen = chat.createdAt;
      project.linesAdded += chat.adds;
      project.files += chat.files;
      project.requests += chat.requests;
    }
  }
  const sessions = world.agents.map((chat): InsightsSession => {
    const old = previousChats.get(chat.id);
    return {
      id: chat.sessionId, project: aliases.get(chat.district) ?? 'jarvis', title: chat.title,
      model: chat.model ?? '', updatedAt: chat.updatedAt ?? '', requests: chat.requests, tokens: chat.tokens,
      toolCalls: old?.toolCalls ?? null, topTools: old?.topTools ?? [],
      lastTool: chat.toolRunning ? chat.tool : null, lastToolOk: null, pending: chat.state === 'blocked' ? 'permission' : null,
      chat: { id: chat.id, vscodeUrl: vscodeChatUrl(chat.sessionUri, chat.id) },
      liveState: chat.archived && chat.state === 'working' ? 'sleeping' : chat.state,
      feature: chat.objectLabel,
      archived: chat.archived, subagent: chat.subagent,
      trafficAt: chat.toolRunning && chat.tool && chat.lastActivity
        ? { [trafficChannel(chat.tool)]: chat.lastActivity } : {},
    };
  });
  const count = new Set(sessions.map(({ id }) => id)).size;
  return {
    source: 'sse', generatedAt: world.generatedAt, sessions, projects: [...projects.values()],
    totals: { sessions: count, tokens: sessions.reduce((sum, session) => sum + session.tokens, 0) },
    external: { ...previous.external, vscodeSessions: count },
  };
}

export function mergeLocalActivity(base: Insights, activity: LocalActivity | null): Insights {
  if (!activity) return base;
  const local = new Map(activity.sessions.map((session) => [session.id, session]));
  const owners = new Map<string, InsightsSession>();
  const rank = (session: InsightsSession) => session.archived ? 0 : session.subagent ? 1 : 2;
  for (const session of base.sessions) {
    const current = owners.get(session.id);
    if (!current || rank(session) > rank(current) ||
        (rank(session) === rank(current) && session.updatedAt > current.updatedAt)) owners.set(session.id, session);
  }
  const sessions = base.sessions.map((session) => {
    const runtime = local.get(session.id);
    if (!runtime || owners.get(session.id) !== session) return session;
    local.delete(session.id);
    if (session.archived) return session;
    return {
      ...session, liveState: runtime.liveState, pending: runtime.pending, lastTool: runtime.lastTool,
      updatedAt: runtime.updatedAt, trafficAt: runtime.trafficAt,
      model: runtime.model && runtime.model !== 'auto' ? runtime.model : session.model,
      toolCalls: Math.max(session.toolCalls ?? 0, runtime.toolCalls ?? 0),
      chat: session.chat ?? runtime.chat,
    };
  });
  sessions.push(...local.values());
  const projects = base.projects.map((project) => {
    const added = [...local.values()].filter((session) => session.project === project.key);
    return { ...project, sessions: project.sessions + added.length };
  });
  for (const session of local.values()) {
    if (projects.some((project) => project.key === session.project)) continue;
    const group = [...local.values()].filter((item) => item.project === session.project);
    projects.push({
      key: session.project, sessions: group.length, tokens: group.reduce((sum, item) => sum + item.tokens, 0),
      firstSeen: session.updatedAt, lastSeen: session.updatedAt, linesAdded: 0, files: 0,
      requests: group.reduce((sum, item) => sum + item.requests, 0),
    });
  }
  return { ...base, generatedAt: activity.generatedAt, sessions, projects };
}
