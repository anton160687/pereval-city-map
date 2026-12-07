import type { InsightsSession, Simulation } from './simulation.ts';

export type TrafficChannel = 'vscode' | 'github' | 'internet';
export function trafficChannel(tool: string): TrafficChannel {
  if (/web_fetch|web_search|fetch|openBrowserPage|navigatePage|runPlaywrightCode/i.test(tool)) return 'internet';
  if (/github|(?:^|[-_])api(?:$|[-_])|mcp.*(?:request|http)/i.test(tool)) return 'github';
  return 'vscode';
}

export function roadActive(simulation: Simulation, channel: TrafficChannel, now: number) {
  return simulation.agents.some(({ session }) =>
    (session.liveState === 'working' && (channel === 'vscode' ||
      (session.lastTool && trafficChannel(session.lastTool) === channel))) ||
    (session.trafficAt?.[channel] && now - Date.parse(session.trafficAt[channel]) >= 0 &&
      now - Date.parse(session.trafficAt[channel]) < 8000));
}

export type LocalActivity = { generatedAt: string; sessions: InsightsSession[] };
