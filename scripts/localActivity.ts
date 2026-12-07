import { existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { vscodeChatUrl } from '../src/liveInsights.ts';
import type { InsightsChat, InsightsSession, LiveState } from '../src/simulation.ts';
import { trafficChannel } from '../src/traffic.ts';

type Event = { type: string; timestamp: string; data: Record<string, unknown> };
type RecordState = {
  offset: number; partial: string; modified: number; project: string; model: string;
  createdAt: string; lastActivity: string; awaiting: boolean; ended: boolean;
  turns: Set<string>; tools: Map<string, string>; permissions: Set<string>;
  requests: number; tokens: number; toolCalls: number; lastTool: string | null;
  trafficAt: NonNullable<InsightsSession['trafficAt']>;
};
const text = (value: unknown) => typeof value === 'string' ? value : '';
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;

function initialState(): RecordState {
  return {
    offset: 0, partial: '', modified: 0, project: 'jarvis', model: '', createdAt: '',
    lastActivity: '', awaiting: false, ended: false, turns: new Set(), tools: new Map(),
    permissions: new Set(), requests: 0, tokens: 0, toolCalls: 0, lastTool: null, trafficAt: {},
  };
}

function applyEvent(state: RecordState, event: Event) {
  const { type, data, timestamp } = event;
  const reset = () => {
    state.awaiting = false;
    state.turns.clear();
    state.tools.clear();
    state.permissions.clear();
  };
  switch (type) {
    case 'session.start': {
      reset();
      state.createdAt = timestamp;
      state.model = text(data.selectedModel);
      const context = data.context;
      if (typeof context === 'object' && context !== null && 'cwd' in context) {
        state.project = basename(text(context.cwd)).toLowerCase() === 'jarvis'
          ? 'jarvis' : basename(text(context.cwd)) || 'jarvis';
      }
      state.ended = false;
      break;
    }
    case 'session.resume':
      reset();
      state.ended = false;
      break;
    case 'user.message':
      reset();
      state.awaiting = true;
      state.ended = false;
      state.trafficAt.vscode = timestamp;
      break;
    case 'assistant.turn_start':
      state.awaiting = false;
      state.turns.add(text(data.turnId));
      state.trafficAt.vscode = timestamp;
      break;
    case 'assistant.turn_end':
      state.awaiting = false;
      state.turns.delete(text(data.turnId));
      break;
    case 'assistant.message':
      state.awaiting = false;
      break;
    case 'external_tool.requested':
    case 'tool.execution_start': {
      const tool = text(data.toolName);
      state.tools.set(text(type === 'external_tool.requested' ? data.requestId : data.toolCallId), tool);
      state.lastTool = tool;
      state.toolCalls++;
      state.trafficAt[trafficChannel(tool)] = timestamp;
      if (text(data.model)) state.model = text(data.model);
      break;
    }
    case 'external_tool.completed':
    case 'tool.execution_complete': {
      const id = text(type === 'external_tool.completed' ? data.requestId : data.toolCallId);
      const tool = state.tools.get(id);
      if (tool) state.trafficAt[trafficChannel(tool)] = timestamp;
      state.tools.delete(id);
      break;
    }
    case 'permission.requested':
      state.permissions.add(text(data.requestId));
      break;
    case 'permission.completed':
      state.permissions.delete(text(data.requestId));
      break;
    case 'session.task_complete':
    case 'session.shutdown':
      reset();
      state.ended = type === 'session.shutdown';
      break;
    case 'session.usage_record': {
      const usage = typeof data.usage === 'object' && data.usage !== null
        ? data.usage as Record<string, unknown> : data;
      state.tokens += count(usage.inputTokens) + count(usage.outputTokens);
      if (text(usage.model)) state.model = text(usage.model);
      state.requests++;
      state.trafficAt.vscode = timestamp;
      if (usage.finishReason === 'stop' || usage.finishReason === 'end_turn') reset();
      else state.awaiting = true;
      break;
    }
    default:
      return;
  }
  state.lastActivity = timestamp;
}

// The Insights index is synced rarely; the agent host knows every chat as soon as it opens.
function readChatLinks(path: string, ids: string[]) {
  const links = new Map<string, InsightsChat>();
  if (!ids.length || !existsSync(path)) return links;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare(
      "SELECT chat_uri, owner_session_uri, json_extract(provider_data, '$.sdkSessionId') AS session_id " +
      `FROM chats_v2 WHERE json_extract(provider_data, '$.sdkSessionId') IN (${ids.map(() => '?').join(',')}) ` +
      "ORDER BY COALESCE(tombstoned, 0), chat_uri LIKE 'ahp-chat://default/%' DESC",
    ).all(...ids);
    for (const { chat_uri: chat, owner_session_uri: owner, session_id: id } of rows) {
      if (typeof chat !== 'string' || typeof id !== 'string' || links.has(id)) continue;
      links.set(id, { id: chat, vscodeUrl: vscodeChatUrl(typeof owner === 'string' ? owner : null, chat) });
    }
  } catch {
    // A busy or unfamiliar agent-host database only delays links until the next scan.
  } finally {
    db?.close();
  }
  return links;
}

// Only lifecycle, tool names and counters leave the server, never tool arguments or messages.
export function createActivityReader(root = process.env.INSIGHTS_SESSION_STATE ||
    join(process.env.INSIGHTS_COPILOT_HOME || join(homedir(), '.copilot'), 'session-state'),
  agentHostDb = process.env.INSIGHTS_AGENT_HOST_DB ||
    join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'agent-host.db')) {
  const cache = new Map<string, RecordState>();
  const chats = new Map<string, InsightsChat>();
  let reading: Promise<{ generatedAt: string; sessions: InsightsSession[] }> | undefined;
  async function scan() {
    const now = Date.now();
    const entries = await readdir(root, { withFileTypes: true });
    const sessions: InsightsSession[] = [];
    const present = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/i.test(entry.name)) continue;
      const file = join(root, entry.name, 'events.jsonl');
      let info;
      try { info = await stat(file); }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
        throw error;
      }
      if (now - info.mtimeMs > 3600_000) continue;
      present.add(entry.name);
      let state = cache.get(entry.name);
      if (!state || info.size < state.offset) state = initialState();
      if (info.size !== state.offset || info.mtimeMs !== state.modified) {
        state = { ...state, turns: new Set(state.turns), tools: new Map(state.tools),
          permissions: new Set(state.permissions), trafficAt: { ...state.trafficAt } };
        const handle = await open(file, 'r');
        try {
          // Chunked reads keep large histories bounded and preserve incomplete UTF-8/JSON lines.
          let buffer = Buffer.from(state.partial, 'base64');
          while (state.offset < info.size) {
            const chunk = Buffer.alloc(Math.min(64 * 1024, info.size - state.offset));
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, state.offset);
            if (!bytesRead) break;
            state.offset += bytesRead;
            buffer = Buffer.concat([buffer, chunk.subarray(0, bytesRead)]);
            let newline;
            while ((newline = buffer.indexOf(10)) >= 0) {
              const line = buffer.subarray(0, newline).toString('utf8');
              buffer = buffer.subarray(newline + 1);
              if (!line.trim()) continue;
              const event: Event = JSON.parse(line);
              if (!event || typeof event.type !== 'string' || !event.data ||
                  !Number.isFinite(Date.parse(event.timestamp))) {
                throw new Error(`Invalid session event in ${entry.name}`);
              }
              applyEvent(state, event);
            }
          }
          // Store bytes losslessly, including a multibyte character split across writes.
          state.partial = buffer.toString('base64');
        } finally { await handle.close(); }
        state.modified = info.mtimeMs;
      }
      cache.set(entry.name, state);
      const tool = [...state.tools.values()].at(-1) ?? null;
      const blocked = state.permissions.size > 0 || [...state.tools.values()].some(t => t === 'ask_user' || t === 'askUser');
      const working = state.awaiting || state.turns.size > 0 || state.tools.size > 0;
      const fresh = now - Date.parse(state.lastActivity) <= 120_000;
      const liveState: LiveState = state.ended ? 'sleeping' : fresh && blocked ? 'blocked'
        : fresh && working ? 'working' : 'standing';
      sessions.push({
        id: entry.name, project: state.project, title: `VS Code · ${entry.name.slice(0, 8)}`,
        model: state.model, updatedAt: state.lastActivity || state.createdAt,
        requests: state.requests, tokens: state.tokens, toolCalls: state.toolCalls,
        topTools: state.lastTool ? [state.lastTool] : [], lastTool: tool, lastToolOk: null,
        pending: liveState === 'blocked' ? 'permission' : null, liveState,
        trafficAt: { ...state.trafficAt },
      });
    }
    for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
    for (const id of chats.keys()) if (!present.has(id)) chats.delete(id);
    const links = readChatLinks(agentHostDb, [...present].filter((id) => !chats.has(id)));
    for (const [id, chat] of links) chats.set(id, chat);
    for (const session of sessions) {
      const chat = chats.get(session.id);
      if (chat) session.chat = chat;
    }
    return { generatedAt: new Date(now).toISOString(), sessions };
  }
  return () => {
    if (!reading) reading = scan().finally(() => { reading = undefined; });
    return reading;
  };
}
