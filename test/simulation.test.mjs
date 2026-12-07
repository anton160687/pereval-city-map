import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advance, agentActivity, applyInsights, cellKey, createSimulation, currentProject, isWorking, reconcileInsights, stationLocation, toggleRoad,
} from '../src/simulation.ts';
import { modelIdentity } from '../src/modelIdentity.ts';
import { applyLivePatch, localFeedUrl, mergeLocalActivity, projectLiveWorld } from '../src/liveInsights.ts';
import { districtLayout, stationBay } from '../src/districtLayout.ts';
import { createActivityReader } from '../scripts/localActivity.ts';
import { roadActive, trafficChannel } from '../src/traffic.ts';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const updatedAt = '2025-01-01T12:00:00.000Z';
const session = (id, project, extra = {}) => ({
  id, project, title: `Задача ${id}`, model: 'gpt-test', updatedAt, requests: 3, tokens: 1000, toolCalls: 10,
  topTools: ['powershell', 'edit'], lastTool: 'view', lastToolOk: true, pending: null, ...extra,
});
const fixture = {
  generatedAt: updatedAt, source: 'test',
  totals: { sessions: 3, tokens: 3000 },
  external: { vscodeSessions: 3, githubCalls: 2, fetchCalls: 1 },
  projects: [
    { key: 'alpha', sessions: 1, tokens: 2000, firstSeen: updatedAt, lastSeen: updatedAt, linesAdded: 5, files: 1, requests: 3 },
    { key: 'beta', sessions: 1, tokens: 500, firstSeen: updatedAt, lastSeen: updatedAt, linesAdded: 0, files: 0, requests: 3 },
    { key: 'jarvis', sessions: 1, tokens: 500, firstSeen: updatedAt, lastSeen: updatedAt, linesAdded: 0, files: 0, requests: 3 },
  ],
  sessions: [
    session('j1', 'jarvis'),
    session('a1', 'alpha', { lastTool: 'read_powershell' }),
    session('b1', 'beta', { pending: 'question' }),
  ],
};
const byId = (world, id) => world.agents.find((agent) => agent.id === id);

test('building footprints grow with session totals without resizing other projects or crossing lot bounds', () => {
  const plots = [0, 1, 12, 120, 1200].map((sessions) => {
    const simulation = createSimulation({
      ...fixture,
      projects: fixture.projects.map((project) => project.key === 'alpha' ? { ...project, sessions } : project),
    });
    const { map, scaleX, scaleY } = districtLayout(simulation);
    const lot = simulation.buildings.find(({ id }) => id === 'alpha');
    const building = map.buildings.find(({ id }) => id === 'alpha');
    assert.ok(building.x > lot.x * scaleX && building.x + building.width < (lot.x + lot.width) * scaleX);
    assert.ok(building.y > lot.y * scaleY && building.y + building.height < (lot.y + lot.height) * scaleY);
    return { building, neighbor: map.buildings.find(({ id }) => id === 'beta') };
  });
  assert.ok(plots[0].building.width > 6);
  for (let index = 1; index < plots.length; index += 1) {
    const { building, neighbor } = plots[index];
    assert.ok(building.width > plots[index - 1].building.width);
    assert.ok(building.height > plots[index - 1].building.height);
    assert.equal(neighbor.width, plots[0].neighbor.width);
    assert.equal(neighbor.height, plots[0].neighbor.height);
  }
});

test('districts contain labeled objects and a distinct position for every resident without changing simulation routes', () => {
  const features = [
    { id: 'src', label: 'src', tier: 'workshop', tokens: 1000 },
    { id: 'deploy', label: 'deploy', tier: 'shed', tokens: 500 },
    { id: 'empty', label: 'Empty object', tier: 'bench', tokens: 0 },
  ];
  const data = {
    ...fixture,
    projects: fixture.projects.map((project) => project.key === 'alpha' ? { ...project, features } : project),
    sessions: [
      ...Array.from({ length: 143 }, (_, index) => session(`a${index}`, 'alpha', {
        feature: index < 100 ? 'src' : index < 140 ? 'deploy' : index === 140 ? 'New object' : null,
      })),
      session('j1', 'jarvis'),
    ],
  };
  const simulation = createSimulation(data);
  const before = structuredClone(simulation);
  const { map, districts } = districtLayout(simulation);
  const project = map.buildings.find(({ id }) => id === 'alpha');
  const objects = districts.get('alpha').objects;
  assert.deepEqual(objects.map(({ label }) => label), ['src', 'deploy', 'Empty object', 'New object', 'Без объекта']);
  assert.deepEqual(objects.map(({ agents }) => agents.length), [100, 40, 0, 1, 2]);
  const agents = map.agents.filter(({ homeProjectId }) => homeProjectId === 'alpha');
  assert.equal(agents.length, 143);
  assert.equal(new Set(agents.map(({ position }) => cellKey(position))).size, 143);
  for (const object of objects) {
    assert.ok(object.x + object.width < project.width);
    assert.ok(object.y + object.height < project.height);
    for (const resident of object.agents) {
      const { position } = byId(map, resident.id);
      assert.ok(position.x >= project.x + object.x && position.x + 0.5 < project.x + object.x + object.width);
      assert.ok(position.y >= project.y + object.y && position.y + 0.5 < project.y + object.y + object.height);
    }
  }
  assert.deepEqual(simulation, before);
  assert.ok(project.width > simulation.buildings.find(({ id }) => id === 'alpha').width);
});

test('overlapping moving agents are displayed individually while routes retain their geometry', () => {
  const simulation = createSimulation({
    ...fixture, sessions: Array.from({ length: 12 }, (_, index) => session(`a${index}`, 'alpha')),
  });
  simulation.agents = simulation.agents.map((agent) => ({
    ...agent, status: 'moving', position: { x: 4, y: 3 }, route: [{ x: 4, y: 3.5 }],
  }));
  const { map, projectCell } = districtLayout(simulation);
  assert.equal(new Set(map.agents.map(({ position }) => cellKey(position))).size, 12);
  assert.deepEqual(map.agents[0].position, projectCell({ x: 4, y: 3 }));
  assert.equal(map.agents[0].route, simulation.agents[0].route);
});

test('routes through resized buildings align with the gates and station rooms', () => {
  const simulation = createSimulation(fixture);
  const { map, agentCell } = districtLayout(simulation);
  for (const project of simulation.buildings) {
    const building = map.buildings.find(({ id }) => id === project.id);
    assert.deepEqual(agentCell(project.gate), building.gate);
    project.stations.forEach((kind, index) => {
      const cell = agentCell(stationLocation(project, kind));
      const bay = stationBay(building, index);
      assert.ok(Math.abs(cell.x + 0.5 - building.x - bay.x) < 1e-9);
      assert.ok(Math.abs(cell.y + 0.5 - building.y - bay.y) < 1e-9);
    });
  }
});

test('Insights projects become buildings around the Jarvis capitol and sessions become agents', () => {
  const world = createSimulation(fixture);
  assert.deepEqual(world.buildings.map((building) => [building.id, building.kind]),
    [['jarvis', 'capitol'], ['alpha', 'project'], ['beta', 'project']]);
  assert.equal(world.buildings[1].tokensSpent, 2000);
  assert.deepEqual(world.agents.map((agent) => [agent.id, agent.homeProjectId, agent.experience]),
    [['j1', 'jarvis', 10], ['a1', 'alpha', 10], ['b1', 'beta', 10]]);
  assert.deepEqual(world.connections.map((connection) => [connection.kind, connection.direction, connection.traffic]),
    [['highway', 'both', 3], ['road', 'both', 2], ['oneway', 'in', 1]]);
});

test('project agents stay home while Jarvis agents walk footpaths between buildings', () => {
  let world = createSimulation(fixture);
  const roads = new Set(world.roads.map(cellKey));
  const visited = new Set();
  for (let i = 0; i < 300; i += 1) {
    const before = world;
    world = advance(world);
    world.agents.forEach((agent, index) => {
      const previous = before.agents[index];
      assert.ok(Math.abs(agent.position.x - previous.position.x) + Math.abs(agent.position.y - previous.position.y) <= 0.5);
      assert.notEqual(agent.status, 'blocked');
      const inside = currentProject(world, agent);
      if (agent.id === 'j1') {
        if (inside) visited.add(inside.id);
        else assert.ok([...roads].some((key) => {
          const [x, y] = key.split(',').map(Number);
          return Math.abs(x - agent.position.x) + Math.abs(y - agent.position.y) <= 0.5;
        }));
      } else {
        assert.equal(inside?.id, agent.homeProjectId);
      }
      if (agent.status === 'visiting') {
        const visit = agent.itinerary[agent.destinationIndex];
        assert.deepEqual(agent.position, stationLocation(world.buildings.find((b) => b.id === visit.projectId), visit.station));
      }
    });
  }
  assert.ok(visited.has('jarvis') && visited.has('alpha'));
});

test('cutting both footpath links blocks Jarvis, and restoring one reopens the route', () => {
  let world = toggleRoad(createSimulation(fixture), { x: 4, y: 4 }).simulation;
  world = toggleRoad(world, { x: 11, y: 4 }).simulation;
  while (byId(world, 'j1').status === 'visiting') world = advance(world);
  while (currentProject(world, byId(world, 'j1'))?.id === 'jarvis' && byId(world, 'j1').status === 'moving') world = advance(world);
  assert.equal(byId(world, 'j1').status, 'blocked');
  world = toggleRoad(world, { x: 4, y: 4 }).simulation;
  assert.equal(byId(world, 'j1').status, 'moving');
  assert.ok(byId(world, 'j1').route.some((cell) => cell.x === 4 && cell.y === 4));
});

test('buildings, objects, gates, external roads and off-map cells are protected', () => {
  const world = createSimulation(fixture);
  for (const cell of [{ x: 7, y: 5 }, { x: 5, y: 9 }, { x: 8, y: 7 }, { x: 1, y: 5 }, { x: 7, y: 9 }, { x: -1, y: 0 }, { x: 2.5, y: 4 }]) {
    const result = toggleRoad(world, cell);
    assert.equal(result.error, true, `${cell.x},${cell.y}`);
    assert.equal(result.simulation, world);
  }
});

test('status bubbles follow live Copilot tools, then fall back to simulated work', () => {
  const world = createSimulation(fixture);
  const fresh = Date.parse(updatedAt) + 60_000;
  const stale = Date.parse(updatedAt) + 86_400_000;
  assert.deepEqual(agentActivity(byId(world, 'a1'), fresh), { label: 'read terminal', live: true });
  assert.deepEqual(agentActivity(byId(world, 'j1'), fresh), { label: 'read', live: true });
  assert.deepEqual(agentActivity({ ...byId(world, 'j1'), session: { ...byId(world, 'j1').session, lastTool: 'powershell' } }, fresh),
    { label: 'run', live: true });
  assert.deepEqual(agentActivity(byId(world, 'b1'), stale), { label: 'question', live: true });
  assert.deepEqual(agentActivity(byId(world, 'a1'), stale), { label: 'plan', live: false });
});

test('with the demo off, Copilot status never falls back to simulated activity', () => {
  const world = createSimulation(fixture);
  const updated = Date.parse(updatedAt);
  const stale = updated + 86_400_000;
  const agent = byId(world, 'a1');
  assert.deepEqual(agentActivity(agent, updated + 60_000, false), { label: 'read terminal', live: true });
  assert.deepEqual(agentActivity(byId(world, 'b1'), stale, false), { label: 'question', live: true });
  assert.equal(agentActivity(agent, stale, false), null);
  assert.deepEqual(agentActivity({ ...agent, session: { ...agent.session, liveState: 'standing' } }, stale, false),
    { label: 'стоит', live: false });
});

test('project colors follow their identity and match all resident uniforms', () => {
  const stats = (key) => ({ ...fixture.projects[0], key });
  const projects = [stats('atlas-platform'), stats('portal-site'), stats('other')];
  const data = { ...fixture, projects, sessions: [
    session('d1', 'atlas-platform'), session('d2', 'atlas-platform'), session('w1', 'portal-site'),
  ] };
  const world = createSimulation(data);
  const reordered = createSimulation({ ...data, projects: [...projects].reverse() });
  assert.equal(new Set(world.buildings.map(({ color }) => color)).size, world.buildings.length);
  for (const agent of world.agents) {
    const color = world.buildings.find(({ id }) => id === agent.homeProjectId).color;
    assert.equal(agent.color, color);
    assert.equal(byId(reordered, agent.id).color, color);
  }
});

test('model badges identify concrete families without guessing the provider of auto or custom sessions', () => {
  assert.equal(modelIdentity('deepseek/deepseek-flash').logo, 'deepseek');
  assert.equal(modelIdentity('claude-opus-5.5').logo, 'claude');
  assert.equal(modelIdentity('gpt-6.2-sol').logo, 'openai');
  assert.equal(modelIdentity('google/gemini-2.5-pro').logo, 'gemini');
  assert.equal(modelIdentity('auto').logo, null);
  assert.deepEqual(modelIdentity('custom/model'), { logo: null, label: 'custom/model' });
});

test('fresh Insights data updates experience without resetting movement', () => {
  let world = createSimulation(fixture);
  for (let i = 0; i < 12; i += 1) world = advance(world);
  const updated = applyInsights(world, {
    ...fixture,
    sessions: fixture.sessions.map((item) => item.id === 'a1'
      ? { ...item, toolCalls: 42, lastTool: 'powershell', model: 'deepseek-flash' } : item),
  });
  assert.equal(byId(updated, 'a1').experience, 42);
  assert.equal(byId(updated, 'a1').session.lastTool, 'powershell');
  assert.equal(modelIdentity(byId(updated, 'a1').role).logo, 'deepseek');
  assert.deepEqual(updated.agents.map((agent) => agent.position), world.agents.map((agent) => agent.position));
  assert.equal(updated.tick, world.tick);
});

test('only working chats start trips, and a paused chat finishes its walk instead of parking on the road', () => {
  const live = (id, state, extra = {}) => ({
    id, state, archived: false, tool: null, toolRunning: false, lastActivity: updatedAt, ...extra,
  });
  const world = {
    protocol: 1, revision: 1, generatedAt: updatedAt, objects: [],
    districts: ['jarvis', 'alpha'].map((id) => ({ id, label: id, tokens: 1000, sessions: 1, lastSeen: updatedAt })),
    agents: ['working', 'standing', 'blocked', 'sleeping'].map((state) => ({
      ...live(state, state), sessionId: 'shared', district: state === 'working' ? 'jarvis' : 'alpha',
      title: `Chat ${state}`, model: null,
      sessionUri: null, updatedAt, createdAt: updatedAt, tokens: 250, requests: 1, adds: 0, files: 0, objectLabel: null,
    })),
  };
  const insights = projectLiveWorld(world, fixture);
  let sim = createSimulation(insights);
  assert.equal(new Set(sim.agents.map(({ id }) => id)).size, 4);
  const idle = sim.agents.slice(1);
  for (let i = 0; i < 5; i++) sim = advance(sim, isWorking);
  const walking = byId(sim, 'working');
  assert.equal(walking.status, 'moving');
  assert.ok(walking.route.length > 0);
  idle.forEach((agent) => assert.equal(byId(sim, agent.id), agent));

  const patch = (revision, state) => ({ protocol: 1, revision, generatedAt: updatedAt, agents: [live('working', state)] });
  assert.throws(() => applyLivePatch(world, patch(3, 'standing')), /revision gap/);
  const pause = applyLivePatch(world, patch(2, 'standing'));
  sim = applyInsights(sim, projectLiveWorld(pause, insights));
  for (let i = 0; i < walking.route.length; i++) sim = advance(sim, isWorking);
  const parked = byId(sim, 'working');
  assert.equal(parked.status, 'visiting');
  assert.deepEqual(parked.position, walking.route.at(-1));
  assert.equal(parked.destinationIndex, walking.destinationIndex);
  for (let i = 0; i < 10; i++) sim = advance(sim, isWorking);
  assert.equal(byId(sim, 'working'), parked);
  sim = reconcileInsights(sim, projectLiveWorld(applyLivePatch(pause, patch(3, 'working')), insights));
  for (let i = 0; i < parked.workTicks; i++) sim = advance(sim, isWorking);
  assert.notEqual(byId(sim, 'working').destinationIndex, parked.destinationIndex);
});

test('a late project beyond the original five slots keeps all agents and existing road edits', () => {
  const projects = Array.from({ length: 5 }, (_, index) => ({ ...fixture.projects[0], key: `p${index}` }));
  const data = { ...fixture, projects, sessions: [session('j1', 'jarvis'), session('p1', 'p1')] };
  let world = toggleRoad(createSimulation(data), { x: 4, y: 4 }).simulation;
  for (let i = 0; i < 6; i++) world = advance(world);
  const next = reconcileInsights(world, {
    ...data, projects: [{ ...projects[0], key: 'overflow' }, ...projects.reverse()],
    sessions: [...data.sessions, session('new', 'overflow')],
  });
  assert.deepEqual(next.buildings.slice(0, 6).map(({ id }) => id), ['jarvis', 'p0', 'p1', 'p2', 'p3', 'p4']);
  assert.ok(next.height > world.height);
  assert.equal(byId(next, 'new').homeProjectId, 'overflow');
  assert.equal(byId(next, 'j1').route, byId(world, 'j1').route);
  assert.ok(!next.roads.some((cell) => cell.x === 4 && cell.y === 4));
  const expanded = reconcileInsights(next, {
    ...data, projects: [...projects, ...['overflow', 'p6', 'p7', 'p8'].map((key) => ({ ...projects[0], key }))],
  });
  const roads = new Set(expanded.roads.map(cellKey));
  assert.ok([11, 12, 13, 14].every((y) => roads.has(`4,${y}`)));
  const lateRoutes = createSimulation({ ...data, projects: [{ ...projects[0], key: 'p5' }, ...projects, { ...projects[0], key: 'overflow' }] });
  const visited = new Set();
  let state = lateRoutes;
  for (let tick = 0; tick < 650; tick++) {
    state = advance(state);
    const agent = byId(state, 'j1');
    if (agent.status === 'visiting') visited.add(agent.itinerary[agent.destinationIndex].projectId);
  }
  assert.ok(visited.has('overflow'));
});

test('the game connects to the local stream but rejects external or unrelated URLs', () => {
  assert.equal(localFeedUrl(' http://127.0.0.1:4790/events?token=test '), 'http://127.0.0.1:4790/events?token=test');
  for (const url of ['https://example.com/events', 'http://localhost.example.com/events',
    'http://localhost:4790/api/world', 'http://a:b@127.0.0.1:4790/events']) {
    assert.throws(() => localFeedUrl(url));
  }
});

test('display footpaths join projected gates without stretching their stroke or resizing during work', () => {
  let simulation = createSimulation({
    ...fixture, sessions: fixture.sessions.map(item => ({ ...item, liveState: 'working' })),
  });
  const initial = districtLayout(simulation);
  for (const { from, to } of initial.streetSegments) {
    assert.ok(from.x === to.x || from.y === to.y);
  }
  for (const building of initial.map.buildings) {
    assert.ok(initial.streetSegments.some(({ from, to }) =>
      cellKey(from) === cellKey(building.gate) || cellKey(to) === cellKey(building.gate)));
  }
  const agent = byId(simulation, 'a1');
  const first = byId(initial.map, 'a1').position;
  simulation = advance(simulation, isWorking);
  const next = districtLayout(simulation);
  assert.deepEqual(next.map.buildings, initial.map.buildings);
  assert.deepEqual(next.map.agents.find(item => item.id === agent.id).position, first);
  for (let i = 0; i < 15; i++) simulation = advance(simulation, isWorking);
  assert.notDeepEqual(byId(districtLayout(simulation).map, 'a1').position, first);
});

test('local runtime adds unindexed sessions and updates only the primary nonarchived chat', () => {
  const base = { ...fixture, sessions: [
    session('shared', 'alpha', { chat: { id: 'archived' }, archived: true, updatedAt: '2026-01-01' }),
    session('shared', 'alpha', { chat: { id: 'main' }, updatedAt: '2025-01-02' }),
    session('shared', 'alpha', { chat: { id: 'child' }, subagent: true, updatedAt: '2026-01-02' }),
  ] };
  const local = { generatedAt: updatedAt, sessions: [
    session('shared', 'alpha', { liveState: 'working', lastTool: 'web_fetch' }),
    session('new', 'new-project', { liveState: 'working' }),
  ] };
  const combined = mergeLocalActivity(base, local);
  assert.equal(combined.sessions.length, 4);
  assert.equal(combined.sessions[0].liveState, undefined);
  assert.equal(combined.sessions[1].liveState, 'working');
  assert.equal(combined.sessions[2].liveState, undefined);
  assert.equal(combined.projects.find(item => item.key === 'new-project').sessions, 1);
  assert.equal(combined.sessions[1].chat.id, 'main');
  assert.equal(mergeLocalActivity(base, null), base);
});

test('traffic follows active channels and recent completions, not historical totals', () => {
  const now = Date.parse(updatedAt);
  let simulation = createSimulation(fixture);
  assert.equal(roadActive(simulation, 'vscode', now), false);
  assert.equal(roadActive(simulation, 'github', now), false);
  simulation.agents[0].session = session('j1', 'jarvis', { liveState: 'working', lastTool: 'web_fetch' });
  assert.equal(roadActive(simulation, 'vscode', now), true);
  assert.equal(roadActive(simulation, 'internet', now), true);
  assert.equal(roadActive(simulation, 'github', now), false);
  simulation.agents[0].session = session('j1', 'jarvis', {
    liveState: 'standing', trafficAt: { github: updatedAt },
  });
  assert.equal(roadActive(simulation, 'github', now + 7999), true);
  assert.equal(roadActive(simulation, 'github', now + 8000), false);
  assert.equal(trafficChannel('github-mcp-server-issue_read'), 'github');
  assert.equal(trafficChannel('openBrowserPage'), 'internet');
});

test('runtime reads SDK external tools and usage, incrementally preserves partial writes and stops finished sessions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-activity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = '12345678-1234-1234-1234-123456789abc';
  await mkdir(join(root, id));
  const file = join(root, id, 'events.jsonl');
  const timestamp = new Date().toISOString();
  const event = (type, data = {}) => JSON.stringify({ type, timestamp, data }) + '\n';
  await writeFile(file,
    event('session.start', { context: { cwd: 'C:\\projects\\alpha' }, selectedModel: 'auto' }) +
    event('user.message', { content: 'PRIVATE MESSAGE' }) +
    event('session.usage_record', { usage: { model: 'gpt-test', inputTokens: 10, outputTokens: 5, finishReason: 'tool_calls' } }) +
    event('external_tool.requested', { requestId: 'web', toolName: 'web_fetch', arguments: 'PRIVATE ARGUMENTS' }));
  const read = createActivityReader(root);
  const first = (await read()).sessions[0];
  assert.equal(first.project, 'alpha');
  assert.equal(first.liveState, 'working');
  assert.equal(first.lastTool, 'web_fetch');
  assert.equal(first.model, 'gpt-test');
  assert.equal(first.tokens, 15);
  assert.equal(first.trafficAt.internet, timestamp);
  assert.ok(!JSON.stringify(first).includes('PRIVATE'));
  assert.deepEqual((await read()).sessions[0], first);

  await appendFile(file, event('external_tool.completed', { requestId: 'web' }));
  assert.equal((await read()).sessions[0].lastTool, null);
  const completion = event('session.usage_record', { usage: { finishReason: 'stop', model: 'gpt-test' } });
  await appendFile(file, completion.slice(0, 30));
  assert.equal((await read()).sessions[0].liveState, 'working');
  await appendFile(file, completion.slice(30));
  assert.equal((await read()).sessions[0].liveState, 'standing');
  await appendFile(file, event('user.message') +
    event('tool.execution_start', { toolCallId: 'ask', toolName: 'ask_user' }));
  assert.equal((await read()).sessions[0].liveState, 'blocked');
  await appendFile(file, event('tool.execution_complete', { toolCallId: 'ask' }) + event('session.task_complete'));
  assert.equal((await read()).sessions[0].liveState, 'standing');
  await writeFile(file, event('session.start') + event('session.shutdown'));
  assert.equal((await read()).sessions[0].liveState, 'sleeping');
});

test('runtime links unindexed sessions to their agent-host chat for history and VS Code', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'jarvis-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = '12345678-1234-1234-1234-123456789abc';
  await mkdir(join(root, id));
  await writeFile(join(root, id, 'events.jsonl'),
    JSON.stringify({ type: 'session.start', timestamp: new Date().toISOString(), data: {} }) + '\n');
  const hostDb = join(root, 'agent-host.db');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(hostDb);
  db.exec('CREATE TABLE chats_v2 (chat_uri TEXT, owner_session_uri TEXT, provider_data TEXT, tombstoned INT)');
  const insert = db.prepare('INSERT INTO chats_v2 VALUES (?, ?, ?, ?)');
  insert.run('ahp-chat://side/old', 'copilotcli:/owner', JSON.stringify({ sdkSessionId: id }), 1);
  insert.run('ahp-chat://default/main', 'copilotcli:/owner', JSON.stringify({ sdkSessionId: id }), 0);
  db.close();

  const [local] = (await createActivityReader(root, hostDb)()).sessions;
  assert.deepEqual(local.chat, {
    id: 'ahp-chat://default/main', vscodeUrl: 'vscode://agents/agent-host-session/ahp-session/owner',
  });
  const [missing] = (await createActivityReader(root, join(root, 'absent.db'))()).sessions;
  assert.equal(missing.chat, undefined);
});
