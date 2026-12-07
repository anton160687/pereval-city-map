import { cellKey, currentProject, isWorking, stationLocation } from './simulation.ts';
import type { Agent, Cell, Project, Simulation } from './simulation.ts';

export type DistrictObject = {
  id: string;
  label: string;
  tier: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  agents: Agent[];
};

const lotMargin = 0.18;
const roomMargin = 0.68;
const roomGap = 0.24;
const minimumRoomWidth = 4.5;
const agentColumns = 5;
const agentSpacing = 0.85;

export function stationBay(project: Project, index: number) {
  const width = (project.width - 2 * roomMargin) / project.stations.length;
  return { x: roomMargin + (index + 0.5) * width, y: project.height - 1.22, width };
}

function buildingPlan(project: Project, agents: Agent[]) {
  const groups = project.features.map((feature) => ({
    id: feature.id, label: feature.label, tier: feature.tier,
    agents: agents.filter((agent) => agent.session.feature === feature.label),
  }));
  const labels = new Set(project.features.map((feature) => feature.label));
  const unassigned = new Map<string, Agent[]>();
  for (const agent of agents) {
    if (agent.session.feature && labels.has(agent.session.feature)) continue;
    const label = agent.session.feature || 'Без объекта';
    const group = unassigned.get(label) ?? [];
    group.push(agent);
    unassigned.set(label, group);
  }
  const items = [
    ...groups,
    ...[...unassigned].map(([label, residents], index) => ({
      id: `unassigned-${index}`, label, tier: null, agents: residents,
    })),
  ];
  // Compress the session scale so small projects stay visible and large ones fit their lots.
  const volume = Math.sqrt(project.sessions / (project.sessions + 64));
  const width = 7.2 + 8 * volume;
  const interiorWidth = width - 2 * roomMargin;
  const columns = Math.max(1, Math.min(items.length,
    Math.floor((interiorWidth + roomGap) / (minimumRoomWidth + roomGap))));
  const roomWidth = (interiorWidth - (columns - 1) * roomGap) / columns;
  const seats = Math.floor((roomWidth - 0.5) / agentSpacing);
  const objects: DistrictObject[] = [];
  let y = 1.32;
  for (let index = 0; index < items.length; index += columns) {
    const row = items.slice(index, index + columns);
    const height = Math.max(...row.map((item) => 1.23 + Math.ceil(item.agents.length / seats) * agentSpacing));
    row.forEach((item, column) => objects.push({
      ...item, x: roomMargin + column * (roomWidth + roomGap), y, width: roomWidth, height,
    }));
    y += height + roomGap;
  }
  return { objects, width, height: Math.max(3.4, y + 1.95) + 1.35 * volume, seats };
}

// The simulation keeps its original coordinates; only the display uses the building plans.
export function districtLayout(simulation: Simulation) {
  const scaleX = 5.2;
  const districts = new Map<string, ReturnType<typeof buildingPlan>>();
  for (const project of simulation.buildings) {
    const residents = simulation.agents.filter((agent) =>
      agent.homeProjectId === project.id ||
      (agent.status === 'visiting' && currentProject(simulation, agent)?.id === project.id));
    districts.set(project.id, buildingPlan(project, residents));
  }
  const scaleY = Math.max(3.5, ...simulation.buildings.map((project) =>
    (districts.get(project.id)!.height + 2 * lotMargin) / project.height));
  const projectCell = ({ x, y }: Cell): Cell => ({
    x: (x + 0.5) * scaleX - 0.5, y: (y + 0.5) * scaleY - 0.5,
  });
  const positions = new Map<string, Cell>();
  const buildings = simulation.buildings.map((project) => {
    const { width, height, objects, seats } = districts.get(project.id)!;
    const entryNorth = project.gate.y < project.y;
    const building = {
      ...project, width, height,
      x: project.x * scaleX + (project.width * scaleX - width) / 2,
      y: project.y * scaleY + (entryNorth ? lotMargin : project.height * scaleY - height - lotMargin),
      gate: projectCell(project.gate),
    };
    for (const object of objects) {
      object.agents.forEach((agent, index) => {
        if (agent.status !== 'visiting' || isWorking(agent)) return;
        const row = Math.floor(index / seats);
        const rowSize = Math.min(seats, object.agents.length - row * seats);
        const offset = (object.width - (rowSize - 1) * agentSpacing) / 2 - 0.5;
        positions.set(agent.id, {
          x: building.x + object.x + offset + index % seats * agentSpacing,
          y: building.y + object.y + 1.19 + row * agentSpacing,
        });
      });
    }
    return building;
  });
  const aisles = simulation.buildings.map((project, index) => {
    const building = buildings[index];
    const first = stationBay(building, 0);
    const last = stationBay(building, project.stations.length - 1);
    return {
      start: project.x, end: project.x + project.width - 1, gate: project.gate,
      y: stationLocation(project, project.stations[0]).y,
      left: building.x + first.x - 0.5, right: building.x + last.x - 0.5,
      floor: building.y + first.y - 0.5, entry: building.gate,
    };
  });
  function agentCell(cell: Cell): Cell {
    for (const { start, end, gate, y, left, right, floor, entry } of aisles) {
      const aisleX = (x: number) => left + (right - left) * (x - start) / (end - start);
      if (cell.y === y && cell.x >= start && cell.x <= end) return { x: aisleX(cell.x), y: floor };
      if (cell.x === gate.x && cell.y > Math.min(gate.y, y) && cell.y < Math.max(gate.y, y)) {
        const progress = (cell.y - gate.y) / (y - gate.y);
        return { x: entry.x + (aisleX(cell.x) - entry.x) * progress, y: entry.y + (floor - entry.y) * progress };
      }
    }
    return projectCell(cell);
  }
  const walkingGroups = new Map<string, Agent[]>();
  for (const agent of simulation.agents) {
    if (positions.has(agent.id)) continue;
    const key = cellKey(agent.position);
    const group = walkingGroups.get(key) ?? [];
    group.push(agent);
    walkingGroups.set(key, group);
  }
  for (const group of walkingGroups.values()) {
    const cell = agentCell(group[0].position);
    group.forEach((agent, index) => {
      positions.set(agent.id, {
        x: cell.x + index % agentColumns * 0.06,
        y: cell.y + Math.floor(index / agentColumns) * 0.06,
      });
    });
  }
  return {
    districts,
    projectCell,
    agentCell,
    scaleX,
    scaleY,
    streetSegments: simulation.roads.flatMap((from) => [[1, 0], [0, 1]].flatMap(([dx, dy]) => {
      const to = { x: from.x + dx, y: from.y + dy };
      return simulation.roads.some((road) => cellKey(road) === cellKey(to))
        ? [{ from: projectCell(from), to: projectCell(to) }] : [];
    })),
    map: {
      ...simulation,
      width: simulation.width * scaleX,
      height: simulation.height * scaleY,
      buildings,
      roads: simulation.roads.map(projectCell),
      objects: simulation.objects.map((object) => ({ ...object, ...projectCell(object) })),
      connections: simulation.connections.map((connection) => ({
        ...connection, from: projectCell(connection.from), to: projectCell(connection.to),
      })),
      agents: simulation.agents.map((agent) => ({ ...agent, position: positions.get(agent.id)! })),
    },
  };
}
