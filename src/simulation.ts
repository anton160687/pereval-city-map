import layout from './world.json' with { type: 'json' };
import snapshot from './insights.json' with { type: 'json' };

export type Cell = { x: number; y: number };
export const stationKinds = {
  intake: { name: 'Доска задач', purpose: 'Здесь агент получает задачу и её критерии приёмки.' },
  desk: { name: 'Рабочий стол', purpose: 'Здесь агент выполняет задачу и готовит результат.' },
  review: { name: 'Стол проверки', purpose: 'Здесь результат сверяют с критериями приёмки.' },
  archive: { name: 'Склад результатов', purpose: 'Здесь хранятся готовые материалы и результаты проверок.' },
  memory: { name: 'Полка памяти', purpose: 'Здесь агент ищет проверенный опыт для новой задачи.' },
  residence: { name: 'Жильё', purpose: 'Домашняя база агентов, закреплённых за этим проектом.' },
} as const;
export type StationKind = keyof typeof stationKinds;

export type InsightsChat = { id: string; vscodeUrl: string | null };
export type LiveState = 'working' | 'blocked' | 'standing' | 'sleeping';
export type InsightsSession = {
  id: string; project: string; title: string; model: string; updatedAt: string; requests: number;
  tokens: number; toolCalls: number | null; topTools: string[]; lastTool: string | null;
  lastToolOk: boolean | null; pending: string | null;
  chat?: InsightsChat | null;
  liveState?: LiveState;
  feature?: string | null;
  trafficAt?: Partial<Record<'vscode' | 'github' | 'internet', string>>;
  archived?: boolean;
  subagent?: boolean;
};
export type InsightsProject = {
  key: string; name?: string; sessions: number; tokens: number; firstSeen: string | null; lastSeen: string | null;
  linesAdded: number; files: number; requests: number;
  features?: { id: string; label: string; tier: string; tokens: number }[];
};
export type Insights = {
  generatedAt: string; source: string;
  totals: { sessions: number; tokens: number };
  external: { vscodeSessions: number; githubCalls: number; fetchCalls: number };
  projects: InsightsProject[];
  sessions: InsightsSession[];
};

export type Project = Cell & {
  id: string;
  name: string;
  kind: 'project' | 'capitol';
  color: string;
  width: number;
  height: number;
  gate: Cell;
  createdOn: string | null;
  lastActive: string | null;
  type: string;
  role: string;
  tokensSpent: number;
  sessions: number;
  linesAdded: number;
  profitPerMonthRub: number | null;
  stations: StationKind[];
  features: NonNullable<InsightsProject['features']>;
};
export type Connection = {
  id: string; name: string; kind: 'highway' | 'road' | 'oneway'; direction: 'both' | 'in';
  from: Cell; to: Cell; meaning: string; traffic: number; trafficUnit: string;
};
type WorldObject = Cell & { id: string; kind: string; name: string };
type Visit = { projectId: string; station: StationKind };
type Status = 'moving' | 'visiting' | 'blocked';
export type Agent = {
  id: string; name: string; color: string; homeProjectId: string; itinerary: Visit[];
  role: string; experience: number | null; skills: string[]; session: InsightsSession;
  position: Cell;
  destinationIndex: number;
  status: Status;
  route: Cell[];
  visits: number;
  workTicks: number;
  energy: number;
};
export type Simulation = {
  tick: number;
  width: number;
  height: number;
  roads: Cell[];
  buildings: Project[];
  connections: Connection[];
  objects: WorldObject[];
  agents: Agent[];
  insightsAt: string;
};

export const defaultInsights = snapshot as Insights;
const directions = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
export const cellKey = ({ x, y }: Cell) => `${x},${y}`;
export const sameCell = (left: Cell, right: Cell) => left.x === right.x && left.y === right.y;

const toolActivities: [RegExp, string][] = [
  [/^(read_powershell|get_terminal_output|read_bash)$/, 'read terminal'],
  [/^(powershell|bash|run_in_terminal|stop_powershell|list_powershell)$/, 'run'],
  [/^(view|read_file|readPage|screenshotPage|get_session_context)$/, 'read'],
  [/^(grep|glob|rg|search_code_subagent|semantic_search|file_search|tool_search_tool)$/, 'search'],
  [/^(edit|create|apply_patch|replace_string_in_file)$/, 'edit'],
  [/^web_fetch$/, 'fetch'],
  [/^(openBrowserPage|navigatePage|runPlaywrightCode|clickElement|typeInPage|hoverElement)$/, 'browser'],
  [/^ask_user$/, 'question'],
  [/^(task|write_agent|read_agent)$/, 'delegate'],
  [/^task_complete$/, 'done'],
  [/^(sql|session_store_sql)$/, 'query'],
  [/^github-mcp/, 'github'],
];
const skillNames: Record<string, string> = {
  run: 'Терминал', 'read terminal': 'Терминал', read: 'Чтение кода', search: 'Поиск', edit: 'Правка кода',
  fetch: 'Веб-поиск', browser: 'Браузер', question: 'Уточнения', delegate: 'Делегирование', done: 'Сдача задач',
  query: 'SQL', github: 'GitHub', think: 'Анализ',
};
const stationActivities: Record<StationKind, string> = {
  intake: 'plan', desk: 'edit', review: 'review', archive: 'write', memory: 'search', residence: 'idle',
};
export const liveWindowMs = 15 * 60 * 1000;

export function toolActivity(tool: string | null) {
  if (!tool) return 'think';
  return toolActivities.find(([pattern]) => pattern.test(tool))?.[1] ?? 'think';
}

export function copilotActivity(session: InsightsSession) {
  if (session.pending === 'question') return 'question';
  if (session.pending) return 'approve';
  return toolActivity(session.lastTool);
}

export function agentActivity(agent: Agent, now: number, includeSimulation = true) {
  const state = agent.session.liveState;
  if (state) {
    const label = state === 'working'
      ? agent.session.lastTool ? copilotActivity(agent.session) : 'работает'
      : { blocked: 'ждёт ответа', standing: 'стоит', sleeping: 'спит' }[state];
    return { label, live: state === 'working' || state === 'blocked' };
  }
  if (now - Date.parse(agent.session.updatedAt) < liveWindowMs || agent.session.pending) {
    return { label: copilotActivity(agent.session), live: true };
  }
  if (!includeSimulation) return null;
  if (agent.status === 'blocked') return { label: 'blocked', live: false };
  if (agent.status === 'moving') return { label: 'walk', live: false };
  return { label: stationActivities[agent.itinerary[agent.destinationIndex].station], live: false };
}

export function isWorking(agent: Agent) {
  return agent.session.liveState === 'working';
}

function agentId(session: InsightsSession) {
  return session.liveState && session.chat ? session.chat.id : session.id;
}

export function stationLocation(project: Project, station: StationKind): Cell {
  const index = project.stations.indexOf(station);
  if (index < 0) throw new Error(`Missing station ${station} in ${project.id}`);
  return {
    x: project.x + index * (project.width - 1) / Math.max(1, project.stations.length - 1),
    y: project.y + (project.gate.y < project.y ? 0.5 : project.height - 1),
  };
}

export function currentProject(simulation: Simulation, agent: Agent) {
  return simulation.buildings.find((project) =>
    agent.position.x >= project.x - 0.25 && agent.position.x < project.x + project.width - 0.5 &&
    agent.position.y >= project.y && agent.position.y < project.y + project.height - 0.5);
}

function walkingNetwork(simulation: Simulation) {
  const network = new Set(simulation.roads.map(cellKey));
  const addLine = (from: Cell, to: Cell) => {
    const distance = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
    for (let step = 0; step <= distance * 2; step += 1) {
      network.add(cellKey({
        x: from.x + Math.sign(to.x - from.x) * step / 2,
        y: from.y + Math.sign(to.y - from.y) * step / 2,
      }));
    }
  };
  for (const road of simulation.roads) {
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const next = { x: road.x + dx, y: road.y + dy };
      if (network.has(cellKey(next))) addLine(road, next);
    }
  }
  for (const project of simulation.buildings) {
    const first = stationLocation(project, project.stations[0]);
    addLine(first, stationLocation(project, project.stations[project.stations.length - 1]));
    addLine({ x: project.gate.x, y: first.y }, project.gate);
  }
  return network;
}

export function buildingAt(simulation: Simulation, cell: Cell) {
  return simulation.buildings.find(({ x, y, width, height }) =>
    cell.x >= x && cell.x < x + width && cell.y >= y && cell.y < y + height);
}

export function connectionCells(connection: Connection) {
  const cells: Cell[] = [];
  const length = Math.abs(connection.to.x - connection.from.x) + Math.abs(connection.to.y - connection.from.y);
  for (let step = 0; step <= length; step += 1) {
    cells.push({
      x: connection.from.x + Math.sign(connection.to.x - connection.from.x) * step,
      y: connection.from.y + Math.sign(connection.to.y - connection.from.y) * step,
    });
  }
  return cells;
}

export function connectionAt(simulation: Simulation, cell: Cell) {
  return simulation.connections.find((connection) => connectionCells(connection).some((item) => sameCell(item, cell)));
}

export function destination(simulation: Simulation, agent: Agent) {
  const { projectId: id } = agent.itinerary[agent.destinationIndex];
  const building = simulation.buildings.find((item) => item.id === id);
  if (!building) throw new Error(`Unknown project: ${id}`);
  return building;
}

export function projectActivity(simulation: Simulation, projectId: string) {
  const residents = simulation.agents.filter((agent) => agent.homeProjectId === projectId);
  const visitors = simulation.agents.filter((agent) =>
    agent.status === 'visiting' && agent.itinerary[agent.destinationIndex].projectId === projectId);
  return { residents, visitors };
}

function parseStation(value: string): StationKind {
  if (Object.hasOwn(stationKinds, value)) return value as StationKind;
  throw new Error(`Unknown station type: ${value}`);
}

function findRoute(roads: Set<string>, from: Cell, to: Cell): Cell[] | null {
  const start = cellKey(from);
  const goal = cellKey(to);
  const queue = [from];
  const parents = new Map<string, Cell | null>([[start, null]]);

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const here = queue[cursor];
    if (cellKey(here) === goal) {
      const path: Cell[] = [];
      let step = here;
      while (!sameCell(step, from)) {
        path.push(step);
        const parent = parents.get(cellKey(step));
        if (!parent) throw new Error('Route reconstruction lost its parent');
        step = parent;
      }
      return path.reverse();
    }

    for (const [dx, dy] of directions) {
      const next = { x: here.x + dx / 2, y: here.y + dy / 2 };
      const key = cellKey(next);
      if (!roads.has(key) || parents.has(key)) continue;
      parents.set(key, here);
      queue.push(next);
    }
  }
  return null;
}

function routeToDestination(simulation: Simulation, roads: Set<string>, agent: Agent): Agent {
  const route = findRoute(roads, agent.position, stationLocation(destination(simulation, agent),
    agent.itinerary[agent.destinationIndex].station));
  return { ...agent, route: route ?? [], status: route === null ? 'blocked' : 'moving' };
}

const profiles: Record<string, Pick<Project, 'type' | 'role' | 'color'> | undefined> = layout.profiles;

function projectStats(key: string, data: Insights) {
  const stats = data.projects.find((item) => item.key === key);
  return {
    createdOn: stats?.firstSeen ?? null, lastActive: stats?.lastSeen ?? null,
    tokensSpent: stats?.tokens ?? 0, sessions: stats?.sessions ?? 0, linesAdded: stats?.linesAdded ?? 0,
    features: stats?.features ?? [],
  };
}

function connectionTraffic(id: string, data: Insights) {
  if (id === 'vscode') return { traffic: data.external.vscodeSessions, trafficUnit: 'сессий' };
  if (id === 'github') return { traffic: data.external.githubCalls, trafficUnit: 'вызовов API' };
  return { traffic: data.external.fetchCalls, trafficUnit: 'загрузок' };
}

function agentSkills(session: InsightsSession) {
  return [...new Set(session.topTools.map((tool) => skillNames[toolActivity(tool)]))];
}

export function createSimulation(data: Insights = defaultInsights): Simulation {
  const roads = layout.roads.flatMap((row, y) => [...row].flatMap((tile, x) =>
    tile === '#' ? [{ x, y }] : []));
  const capitol: Project = {
    ...layout.capitol, kind: 'capitol', ...layout.profiles.jarvis, ...projectStats('jarvis', data),
    profitPerMonthRub: null, stations: layout.capitol.stations.map(parseStation),
  };
  const projectsOnMap = data.projects.filter(({ key }) => key !== capitol.id);
  const projectKeys = projectsOnMap.map(({ key }) => key);
  const unusedColors = Object.entries(layout.profiles)
    .filter(([key]) => key !== capitol.id && !projectKeys.includes(key))
    .map(([, profile]) => profile.color);
  const overflow = Math.max(0, projectKeys.length - layout.slots.length);
  const overflowRows = Math.ceil(overflow / 3);
  const slots = [...layout.slots, ...Array.from({ length: overflow }, (_, index) => {
    const x = [1, 6, 12][index % 3];
    const y = layout.height + 1 + Math.floor(index / 3) * 3;
    return { x, y, width: 3, height: 2, gate: { x: x + 1, y: y - 1 },
      color: layout.slots[index % layout.slots.length].color, stations: ['intake', 'desk', 'residence'] };
  })];
  if (overflowRows) {
    for (let y = 8; y <= layout.height + (overflowRows - 1) * 3; y += 1) {
      roads.push({ x: 4, y });
      if (y >= layout.height && (y - layout.height) % 3 === 0) {
        for (let x = 2; x <= 13; x += 1) if (x !== 4) roads.push({ x, y });
      }
    }
  }
  const buildings = [capitol, ...projectsOnMap.map(({ key, name }, index): Project => {
    const slot = slots[index];
    const profile = (Object.hasOwn(profiles, key) ? profiles[key] : undefined)
      ?? { type: 'Проект', role: 'Нет описания', color: unusedColors.shift() ?? slot.color };
    return {
      ...slot, id: key, name: name ?? key, kind: 'project', ...profile, ...projectStats(key, data),
      profitPerMonthRub: null, stations: slot.stations.map(parseStation),
    };
  })];
  const simulation: Simulation = {
    tick: 0,
    width: layout.width,
    height: layout.height + overflowRows * 3 + (overflowRows ? 1 : 0),
    roads,
    buildings,
    connections: layout.connections.map((connection) => ({
      ...connection, kind: connection.kind as Connection['kind'], direction: connection.direction as Connection['direction'],
      ...connectionTraffic(connection.id, data),
    })),
    objects: layout.objects,
    agents: [],
    insightsAt: data.generatedAt,
  };

  const projects = buildings.filter((building) => building.kind === 'project');
  const homeSessions = data.sessions.filter((session) => buildings.some((building) => building.id === session.project));
  const homeOrders = new Map<string, number>();
  simulation.agents = homeSessions.map((session, index): Agent => {
    const home = buildings.find((building) => building.id === session.project)!;
    const order = homeOrders.get(home.id) ?? 0;
    homeOrders.set(home.id, order + 1);
    let itinerary: Visit[];
    if (home.kind === 'capitol') {
      const routes = projects.filter((_, projectIndex) => projectIndex % 2 === order % 2);
      itinerary = [{ projectId: home.id, station: home.stations[order % home.stations.length] }];
      for (const project of routes) {
        itinerary.push({ projectId: project.id, station: project.stations[0] }, { projectId: home.id, station: 'review' });
      }
      itinerary.push({ projectId: home.id, station: 'residence' });
    } else {
      itinerary = home.stations.map((_, step) => ({
        projectId: home.id, station: home.stations[(step + order) % home.stations.length],
      }));
    }
    return {
      id: agentId(session),
      name: layout.names[index % layout.names.length], color: home.color,
      homeProjectId: home.id, itinerary, role: session.model, experience: session.toolCalls,
      skills: agentSkills(session), session,
      position: stationLocation(destinationFor(buildings, itinerary[0]), itinerary[0].station),
      destinationIndex: 0, status: 'visiting', route: [], visits: 0, workTicks: 3 + (index % 4), energy: 90 - (index * 7) % 40,
    };
  });
  return simulation;
}

function destinationFor(buildings: Project[], visit: Visit) {
  const building = buildings.find((item) => item.id === visit.projectId);
  if (!building) throw new Error(`Unknown project: ${visit.projectId}`);
  return building;
}

export function applyInsights(simulation: Simulation, data: Insights): Simulation {
  const sessions = new Map(data.sessions.map((session) => [agentId(session), session]));
  return {
    ...simulation,
    insightsAt: data.generatedAt,
    buildings: simulation.buildings.map((building) => ({ ...building, ...projectStats(building.id, data) })),
    connections: simulation.connections.map((connection) => ({ ...connection, ...connectionTraffic(connection.id, data) })),
    agents: simulation.agents.map((agent) => {
      const session = sessions.get(agent.id);
      return session ? { ...agent, session, role: session.model, experience: session.toolCalls, skills: agentSkills(session) } : agent;
    }),
  };
}

export function reconcileInsights(simulation: Simulation, data: Insights): Simulation {
  const order = new Map(simulation.buildings.map(({ id }, index) => [id, index]));
  const next = createSimulation({
    ...data,
    projects: [...data.projects].sort((a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity)),
  });
  const previous = new Map(simulation.agents.map((agent) => [agent.id, agent]));
  const sameLayout = simulation.buildings.every((building, index) => next.buildings[index]?.id === building.id);
  if (!sameLayout) return { ...next, tick: simulation.tick };

  // The next district road begins just after the previous row's gate road.
  const seam = next.height === simulation.height ? next.height : simulation.height === layout.height ? 8 : simulation.height - 3;
  const existingRoads = new Set(simulation.roads.map(cellKey));
  const roads = [...simulation.roads, ...next.roads.filter((cell) => cell.y >= seam && !existingRoads.has(cellKey(cell)))];
  const agents = next.agents.map((agent) => {
    const old = previous.get(agent.id);
    if (!old || old.homeProjectId !== agent.homeProjectId) return agent;
    return { ...old, session: agent.session, role: agent.role, experience: agent.experience, skills: agent.skills };
  });
  return { ...next, tick: simulation.tick, roads, agents };
}

export function advance(simulation: Simulation, canWork: (agent: Agent) => boolean = () => true): Simulation {
  let walkable: Set<string> | undefined;
  const agents = simulation.agents.map((agent): Agent => {
    if (agent.status === 'blocked') return agent;
    // An idle chat finishes its current walk so it never parks on a road, but starts no new trips.
    if (!canWork(agent) && agent.status !== 'moving') return agent;
    if (agent.status === 'visiting') {
      const resting = agent.itinerary[agent.destinationIndex].station === 'residence';
      if (agent.workTicks > 1) return {
        ...agent, workTicks: agent.workTicks - 1,
        energy: Math.max(0, Math.min(100, agent.energy + (resting ? 3 : -1))),
      };
      return routeToDestination(simulation, walkable ??= walkingNetwork(simulation), {
        ...agent, destinationIndex: (agent.destinationIndex + 1) % agent.itinerary.length,
        visits: agent.visits + 1, workTicks: 0,
      });
    }
    const [position = agent.position, ...route] = agent.route;
    return {
      ...agent, position, route,
      status: route.length === 0 ? 'visiting' : 'moving',
      workTicks: route.length === 0 ? 5 : 0,
    };
  });
  return { ...simulation, tick: simulation.tick + 1, agents };
}

export type RoadResult = { simulation: Simulation; message: string; error: boolean };

export function toggleRoad(simulation: Simulation, cell: Cell): RoadResult {
  const reject = (message: string): RoadResult => ({ simulation, message, error: true });
  if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y) ||
      cell.x < 0 || cell.y < 0 || cell.x >= simulation.width || cell.y >= simulation.height) {
    return reject('Эта клетка находится за границей карты.');
  }
  if (buildingAt(simulation, cell) || simulation.objects.some((object) => sameCell(object, cell))) {
    return reject('Здесь уже стоит здание или объект.');
  }
  if (simulation.buildings.some((building) => sameCell(building.gate, cell))) {
    return reject('Вход в здание нельзя убрать.');
  }
  const external = connectionAt(simulation, cell);
  if (external) return reject(`Здесь проходит внешняя дорога «${external.name}».`);
  if (simulation.agents.some((agent) => !currentProject(simulation, agent) &&
      Math.abs(agent.position.x - cell.x) + Math.abs(agent.position.y - cell.y) < 1)) {
    return reject('Подождите, пока агент уйдёт с этой клетки.');
  }
  const removing = simulation.roads.some((road) => sameCell(road, cell));
  const roads = removing ? simulation.roads.filter((road) => !sameCell(road, cell)) : [...simulation.roads, cell];
  const walkable = walkingNetwork({ ...simulation, roads });
  const agents = simulation.agents.map((agent) => agent.status === 'visiting'
    ? agent : routeToDestination(simulation, walkable, agent));
  return {
    simulation: { ...simulation, roads, agents },
    message: removing ? 'Дорожка убрана. Маршруты пересчитаны.' : 'Дорожка добавлена. Маршруты пересчитаны.',
    error: false,
  };
}
