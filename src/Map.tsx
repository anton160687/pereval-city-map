import { useEffect, useMemo, useState } from 'react';
import { MapViewport, gutter } from './MapViewport.tsx';
import { CityTerrain } from './CityTerrain.tsx';
import { districtLayout, stationBay } from './districtLayout.ts';
import type { DistrictObject } from './districtLayout.ts';
import { modelIdentity } from './modelIdentity.ts';
import { roadActive } from './traffic.ts';
import { agentActivity, cellKey, connectionCells, isWorking, projectActivity, sameCell, stationKinds } from './simulation.ts';
import type { Agent, Cell, Connection, Project, Simulation, StationKind } from './simulation.ts';

const tile = 42;
const center = (coordinate: number) => coordinate * tile + tile / 2;
const roadWidths = { highway: 54, road: 40, oneway: 28 } as const;
const activeAgentScale = 1.6;
const cars = ['car_blue_small_1', 'car_red_small_3', 'car_green_small_2', 'car_black_small_4'];
const countFormat = new Intl.NumberFormat('ru-RU');
function stationPosition(project: Project, index: number) {
  const { x, y, width } = stationBay(project, index);
  return { x: x * tile, y: y * tile, width: width * tile };
}

function roadGeometry(connection: Connection, map?: { width: number; height: number }) {
  const dx = Math.sign(connection.to.x - connection.from.x);
  const dy = Math.sign(connection.to.y - connection.from.y);
  const start = { x: center(connection.from.x) - dx * tile / 2, y: center(connection.from.y) - dy * tile / 2 };
  const end = { x: center(connection.to.x) + dx * tile / 2, y: center(connection.to.y) + dy * tile / 2 };
  if (map) {
    // Horizontal roads run on through the side gutters to the edge of the scrollable area.
    if (dy === 0) start.x = dx > 0 ? -gutter * map.width * tile : (1 + gutter) * map.width * tile;
    else start.y = dy > 0 ? 0 : map.height * tile;
  }
  return { dx, dy, start, end, width: roadWidths[connection.kind] };
}

function RoadLane({ from, to, offset, nx, ny, color, dash = '' }: {
  from: Cell; to: Cell; offset: number; nx: number; ny: number; color: string; dash?: string;
}) {
  return <line x1={from.x + nx * offset} y1={from.y + ny * offset} x2={to.x + nx * offset} y2={to.y + ny * offset}
    stroke={color} strokeWidth="1.6" strokeDasharray={dash} />;
}

function Car({ from, to, offset, nx, ny, image, duration, delay, moving }: {
  from: Cell; to: Cell; offset: number; nx: number; ny: number; image: string; duration: number; delay: number; moving: boolean;
}) {
  const path = `M${from.x + nx * offset} ${from.y + ny * offset}L${to.x + nx * offset} ${to.y + ny * offset}`;
  return (
    <g className="traffic-car" transform={moving ? undefined
      : `translate(${(from.x + to.x) / 2 + nx * offset},${(from.y + to.y) / 2 + ny * offset}) rotate(${Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI})`}>
      <image href={`assets/kenney/${image}.png`} x="-6.5" y="-11.5" width="13" height="23" transform="rotate(90)" />
      {moving && <>
        <animateMotion path={path} dur={`${duration}s`} begin={`-${delay}s`} repeatCount="indefinite" rotate="auto" />
        <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.12;.88;1" dur={`${duration}s`} begin={`-${delay}s`} repeatCount="indefinite" />
      </>}
    </g>
  );
}

function ExternalRoad({ connection, map, animate, motion, selected }: {
  connection: Connection; map: { width: number; height: number }; animate: boolean; motion: boolean; selected: boolean;
}) {
  const { dx, dy, start, end, width } = roadGeometry(connection, map);
  const nx = -dy;
  const ny = dx;
  const half = width / 2;
  const box = {
    x: Math.min(start.x, end.x) - (dx === 0 ? half : 0), y: Math.min(start.y, end.y) - (dy === 0 ? half : 0),
    width: Math.abs(end.x - start.x) || width, height: Math.abs(end.y - start.y) || width,
  };
  const length = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
  const chevrons = Array.from({ length: Math.floor(length / tile) }, (_, index) => {
    const at = (index + 0.5) * tile;
    const x = start.x + dx * at;
    const y = start.y + dy * at;
    return `M${x - dx * 4 + nx * 5} ${y - dy * 4 + ny * 5}L${x + dx * 3} ${y + dy * 3}L${x - dx * 4 - nx * 5} ${y - dy * 4 - ny * 5}`;
  }).join('');
  const lanes = connection.kind === 'highway' ? [width / 8, width * 3 / 8]
    : connection.kind === 'road' ? [width / 4] : [0];
  const horizontal = dy === 0;
  const label = horizontal
    ? { x: dx > 0 ? 4 : map.width * tile - 4, y: start.y - half - 6,
        anchor: dx > 0 ? 'start' : 'end' }
    : { x: start.x + half + 6, y: center(connection.from.y) + 4, anchor: 'start' };
  const arrow = connection.direction === 'both' ? '⇄' : '→';

  return (
    <g className="external-road" data-channel={connection.id} data-active={animate}>
      <rect {...box} fill="#2c2f2e" opacity=".55" transform="translate(0 3)" />
      <rect {...box} fill="#344947" stroke={selected ? '#fff0b5' : animate ? '#f1ca84' : '#dfd1a7'}
        strokeWidth={selected || animate ? 3 : 2} />
      <rect {...box} fill="url(#asphalt)" opacity=".18" />
      <RoadLane from={start} to={end} offset={half - 2.5} nx={nx} ny={ny} color="#eef3ee" />
      <RoadLane from={start} to={end} offset={-(half - 2.5)} nx={nx} ny={ny} color="#eef3ee" />
      {connection.kind === 'highway' && <>
        <RoadLane from={start} to={end} offset={1.3} nx={nx} ny={ny} color="#f1c84b" />
        <RoadLane from={start} to={end} offset={-1.3} nx={nx} ny={ny} color="#f1c84b" />
        <RoadLane from={start} to={end} offset={width / 4} nx={nx} ny={ny} color="#eef3ee" dash="6 6" />
        <RoadLane from={start} to={end} offset={-width / 4} nx={nx} ny={ny} color="#eef3ee" dash="6 6" />
      </>}
      {connection.kind === 'road' && <RoadLane from={start} to={end} offset={0} nx={nx} ny={ny} color="#eef3ee" dash="7 6" />}
      {connection.kind === 'oneway' && <path d={chevrons} fill="none" stroke="#f4f1df" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {animate && lanes.flatMap((offset, lane) => {
        const inbound = { from: start, to: end };
        const outbound = { from: end, to: start };
        const duration = length / 70 + lane;
        const trips = connection.direction === 'both'
          ? [{ ...inbound, side: 1 }, { ...outbound, side: -1 }]
          : [{ ...inbound, side: 0 }, { ...inbound, side: 0, later: true }];
        return trips.map((trip, index) => (
          <Car key={`${lane}-${index}`} from={trip.from} to={trip.to} offset={trip.side * offset}
            nx={nx} ny={ny} image={cars[(lane * 2 + index) % cars.length]} duration={duration} moving={motion}
            delay={(lane * 1.7 + index * duration / 2) % duration} />
        ));
      })}
      <text x={label.x} y={label.y} textAnchor={label.anchor as 'start' | 'middle' | 'end'} className="road-sign">
        {connection.name} {arrow} {connection.traffic.toLocaleString('ru-RU')} {connection.trafficUnit}{animate ? ' · движение' : ''}
      </text>
    </g>
  );
}

function Crossings({ simulation, projectCell }: { simulation: Simulation; projectCell: (cell: Cell) => Cell }) {
  return <>
    {simulation.connections.flatMap((connection) => {
      const { dy, width } = roadGeometry(connection);
      return connectionCells(connection)
        .filter((cell) => simulation.roads.some((road) => sameCell(road, cell)))
        .map((cell) => (
          <g key={`${connection.id}-${cellKey(cell)}`} transform={`translate(${center(projectCell(cell).x)},${center(projectCell(cell).y)})${dy === 0 ? '' : ' rotate(90)'}`}>
            {Array.from({ length: Math.floor(width / 6) }, (_, stripe) => (
              <rect key={stripe} x="-8" y={-width / 2 + 2 + stripe * 6} width="16" height="3" fill="#f3f0e4" opacity=".9" />
            ))}
          </g>
        ));
    })}
  </>;
}

function StatusBubble({ label, live }: { label: string; live: boolean }) {
  const width = 12 + label.length * 4.4;
  return (
    <g className="status-bubble" transform="translate(0,-37)">
      <path d={`M${-width / 2} -7h${width}v11h${-width / 2 + 3}l-3 3-3-3h${-width / 2 + 3}z`}
        fill={live ? '#f7e9b9' : '#24352c'} stroke={live ? '#4a3a24' : '#7c9483'} strokeWidth=".8" />
      {live && <circle cx={-width / 2 + 5} cy="-1.5" r="2" fill="#2f9d5b" />}
      <text x={live ? 2.5 : 0} y="1" className={live ? 'status-text live' : 'status-text'}>{label}</text>
    </g>
  );
}

export function ModelBadge({ model, size = 15, x, y }: { model: string; size?: number; x?: number; y?: number }) {
  const { logo, label } = modelIdentity(model);
  return (
    <svg className="model-badge" x={x} y={y} width={size} height={size} viewBox="0 0 16 16"
      role="img" aria-label={label}>
      <title>{label}</title>
      <rect x=".5" y=".5" width="15" height="15" rx="4" fill="#f6eddb" stroke="#3d4235" />
      {logo ? <image href={`assets/models/${logo}.svg`} x="3" y="3" width="10" height="10" />
        : <path d="M5 5h6v6H5zM3.5 6.5H5m-1.5 3H5m6-3h1.5m-1.5 3h1.5M6.5 5V3.5m3 1.5V3.5m-3 7.5v1.5m3-1.5v1.5"
          fill="none" stroke="#3d4235" strokeWidth=".85" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

export function Person({ color, detailed = false }: { color: string; detailed?: boolean }) {
  return <g aria-hidden="true">
    <ellipse cy="1" rx="8" ry="3" fill="#172720" opacity=".55" />
    <path d="M-3-8-4-1M3-8 4-1" stroke="#344844" strokeWidth="4" strokeLinecap="round" />
    <path d="M-5-1h2m6 0h2" stroke="#2d352d" strokeWidth="2.4" strokeLinecap="round" />
    <path d="M-5-16-8-8M5-16 8-8" stroke="#e4b58b" strokeWidth="3.2" strokeLinecap="round" />
    <path d="M-5-16-7-11M5-16 7-11" stroke={color} strokeWidth="4" strokeLinecap="round" />
    <path d="M-5-17Q0-20 5-17L5-7H-5Z" fill={color} stroke="#302f28" strokeWidth="1" />
    <path d="M-4.7-9h9.4M-2-18l2 2 2-2" fill="none" stroke="#58473a" strokeWidth="1.25" />
    <circle cy="-23" r="5" fill="#eac29a" />
    <path d="M-5-23q-1-8 7-5l3 5-4-2-6 2" fill="#513b2c" />
    <path d="M1-23h1" stroke="#493329" strokeWidth="1.3" strokeLinecap="round" />
    {detailed && <g className="uniform-detail">
      <path d="M-3-16l5 6M-6-12h1m10 0h1" stroke="#f6e8cb" strokeWidth=".9" strokeLinecap="round" />
      <path d="M-3-14h2v2h-2z" fill="#4c4034" />
      <rect x="-.8" y="-9.6" width="1.7" height="1.3" rx=".28" fill="#f6e8cb" />
      <path d="M-1.4-20.6q1.4.6 2.4-.1M-3.4-25.8l2.7-.8" fill="none" stroke="#8e6048" strokeWidth=".6" strokeLinecap="round" />
      <path d="M-4.8-1.4h1m7 0h1" stroke="#b0a68e" strokeWidth=".6" strokeLinecap="round" />
    </g>}
  </g>;
}

function Furniture({ kind }: { kind: StationKind }) {
  switch (kind) {
    case 'intake': return <>
      <rect x="-12" y="-10" width="24" height="20" rx="2" fill="#a16b4b" />
      <path d="M-8-7h9v11h-9zM3-3h6v9H3z" fill="#f3dcad" />
      <path d="M-6-4h5m-5 3h4m7 1h2" stroke="#825237" />
    </>;
    case 'desk': return <>
      <rect x="-13" y="-10" width="26" height="17" rx="2" fill="#a27855" />
      <rect x="-8" y="-8" width="13" height="8" rx="1" fill="#496d64" />
      <path d="M-6-6h9v4h-9z" fill="#a4ccc4" />
      <path d="M-6 3H4m5-9v7" stroke="#e9cd9b" />
      <rect x="-5" y="8" width="10" height="5" rx="2" fill="#6d8d80" />
    </>;
    case 'review': return <>
      <rect x="-12" y="-10" width="24" height="20" rx="3" fill="#779389" />
      <rect x="-6" y="-7" width="12" height="14" rx="1" fill="#f2deb4" />
      <path d="M-3-7h6m-6 7 2 2 4-5" fill="none" stroke="#3d6652" strokeWidth="1.5" strokeLinecap="round" />
    </>;
    case 'archive': return <>
      <rect x="-13" y="-10" width="26" height="20" rx="2" fill="#9a6f50" />
      <path d="M-10-6h20v12h-20z" fill="#b68e64" />
      <path d="M-10 0h20M-3-3h6m-6 6h6" stroke="#634837" />
    </>;
    case 'memory': return <>
      <rect x="-13" y="-10" width="26" height="20" rx="2" fill="#986e52" />
      <path d="M-9-6h4v11h-4z" fill="#d6b87b" />
      <path d="M-3-5h4V5h-4z" fill="#8cae9c" />
      <path d="m3-5 4-1 3 10-4 1z" fill="#d29383" />
    </>;
    case 'residence': return <>
      <rect x="-13" y="-9" width="26" height="18" rx="3" fill="#9f7d55" />
      <rect x="-10" y="-6" width="7" height="12" rx="2" fill="#eedab1" />
      <rect x="-1" y="-6" width="11" height="12" rx="1" fill="#77978e" />
      <path d="M2-6v12m4-12v12" fill="none" stroke="#b3c9b8" strokeWidth="1" />
    </>;
  }
}

const parapet = 6;
const groundStorey = 22;
const storey = 14;
const maxStoreys = 12;
const glassStoreys = 9;

// Log scale: ~70M tokens → 5 floors, ~1B → 9 floors (glass tower), capped at 12.
export function buildingStoreys(tokens: number) {
  const level = Math.floor(8 / 3 * Math.log10(Math.max(tokens, 1e6) / 1e6));
  return Math.min(maxStoreys, 1 + level);
}

function FacadePatterns() {
  return <>
    <pattern id="facade-brick" width="22" height={storey} y={parapet} patternUnits="userSpaceOnUse">
      <path d={`M0 .5h22M0 ${storey / 2}h22M11 0v${storey / 2}M4 ${storey / 2}v${storey / 2}`}
        stroke="#00000033" strokeWidth="1" fill="none" />
      <rect x="7" y="3" width="9" height="8" fill="#2a2620" stroke="#d8b98a" strokeWidth="1.2" />
      <rect x="8" y="4" width="7" height="6" fill="#f0c879" opacity=".75" />
    </pattern>
    <pattern id="facade-brick-side" width={storey} height="22" x={parapet} patternUnits="userSpaceOnUse">
      <path d={`M.5 0v22M${storey / 2} 0v22`} stroke="#00000033" strokeWidth="1" fill="none" />
      <rect x="3" y="7" width="8" height="9" fill="#2a2620" stroke="#c9a978" strokeWidth="1.2" />
      <rect x="4" y="8" width="6" height="7" fill="#d9ae66" opacity=".6" />
    </pattern>
    <pattern id="facade-glass" width="18" height={storey} y={parapet} patternUnits="userSpaceOnUse">
      <rect width="18" height={storey} fill="#7fb8cc" />
      <rect y="0" width="18" height="2.5" fill="#d7e7ea" />
      <path d={`M.5 2.5v${storey}`} stroke="#25404b" strokeWidth="1.2" />
    </pattern>
    <pattern id="facade-glass-side" width={storey} height="18" x={parapet} patternUnits="userSpaceOnUse">
      <rect width={storey} height="18" fill="#5d93a8" />
      <rect x="0" width="2.5" height="18" fill="#bcd3d8" />
      <path d={`M2.5 .5h${storey}`} stroke="#203842" strokeWidth="1.2" />
    </pattern>
    <linearGradient id="glass-sheen" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stopColor="#ffffff" stopOpacity=".38" />
      <stop offset=".45" stopColor="#ffffff" stopOpacity=".04" />
      <stop offset=".6" stopColor="#ffffff" stopOpacity=".22" />
      <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
    </linearGradient>
  </>;
}

function ProjectBuilding({ project, objects, selected, station, active }: {
  project: Project; objects: DistrictObject[]; selected: boolean; station: StationKind | null; active: Set<StationKind>;
}) {
  const width = project.width * tile;
  const height = project.height * tile;
  const right = width - 24;
  const floor = height - 31;
  const storeys = buildingStoreys(project.tokensSpent);
  const glass = storeys >= glassStoreys;
  // Oblique projection: wall height grows with storeys, the sideways lean grows slower to stay compact.
  const wallHeight = parapet + groundStorey + (storeys - 1) * storey;
  const lean = 21 + (wallHeight - 28) * 0.3;
  const slope = lean / wallHeight;
  const upper = wallHeight - groundStorey;
  const doorX = center(project.gate.x - project.x);
  const entryNorth = project.gate.y < project.y;
  const trim = selected ? '#fff0b5' : project.color;
  const tint = (base: string, amount: number) => `color-mix(in srgb, ${project.color} ${amount}%, ${base})`;
  const front = glass ? '#3d6878' : tint('#8a4a33', 16);
  const side = glass ? '#2c4d5a' : tint('#5e3326', 16);
  const material = glass ? 'glass' : 'brick';

  return <g className="project-building" data-project-id={project.id} data-storeys={storeys} data-material={material}
    transform={`translate(${project.x * tile},${project.y * tile})`}>
    <rect className="building-shadow" x="5" y="7" width={right + lean - 2} height={floor + wallHeight} rx="4" />
    <g transform={`matrix(${slope} 1 0 1 ${right} 0)`}>
      <rect x="0" y="3" width={wallHeight} height={floor - 3} fill={side} stroke="#2c3026" strokeWidth="2" />
      {storeys > 1 && <rect x={parapet} y="3" width={upper - parapet} height={floor - 3} fill={`url(#facade-${material}-side)`} />}
      <rect x={upper} y="3" width={groundStorey} height={floor - 3} fill={glass ? '#24414b' : side} opacity=".9" />
      <path d={`M${upper} 3V${floor}`} stroke={glass ? '#d7e7ea' : '#3c2a20'} strokeWidth="1.5" />
    </g>
    <g transform={`matrix(1 0 ${slope} 1 0 ${floor})`}>
      <rect x="3" y="0" width={right - 3} height={wallHeight} fill={front} stroke="#382e24" strokeWidth="2" />
      {storeys > 1 && <rect x="3" y={parapet} width={right - 3} height={upper - parapet} fill={`url(#facade-${material})`} />}
      {glass && <rect x="3" y="0" width={right - 3} height={upper} fill="url(#glass-sheen)" />}
      <rect x="3" y={upper} width={right - 3} height={groundStorey} fill={glass ? '#2b4752' : tint('#554131', 62)} />
      <path d={`M3 ${upper}H${right}`} stroke={glass ? '#d7e7ea' : '#3c2a20'} strokeWidth="1.5" />
      <path d={`M5 ${wallHeight - 5}H${right - 1}`} fill="none" stroke="#45372b" strokeWidth="2" />
      {project.stations.map((kind, index) => {
        const x = stationPosition(project, index).x + 6;
        return !entryNorth && Math.abs(x + slope * (wallHeight - 17) - doorX) < 34 ? null : (
          <rect key={kind} x={x - 15} y={wallHeight - 22} width="25" height="10" fill="#324638" stroke="#4e3c2d" strokeWidth="1.5" />
        );
      })}
    </g>
    <rect x="3" y="3" width={right - 3} height={floor - 3} fill="url(#floorboards)" stroke={trim} strokeWidth="5" />
    <rect x="7" y="7" width={right - 11} height="42" fill={tint('#23352b', 15)} />
    <path d={`M7 49H${right - 4}`} stroke={trim} strokeWidth="2" />
    <foreignObject x="16" y="7" width={right - 30} height="42">
      <div className="building-sign">
        <span className="building-name">{project.name}</span>
        <span className="building-sessions">{countFormat.format(project.sessions)}</span>
      </div>
    </foreignObject>
    {objects.map((object) => {
      const roomWidth = object.width * tile;
      const roomHeight = object.height * tile;
      return (
        <g key={object.id} className="district-object" data-object-id={object.id}
          transform={`translate(${object.x * tile},${object.y * tile})`}>
          <rect width={roomWidth} height={roomHeight} fill={tint('#23372e', 19)} />
          <path d={`M${roomWidth - 35} ${roomHeight}H0V0H${roomWidth}V${roomHeight}h-13`}
            fill="none" stroke={project.color} strokeWidth="2.5" />
          <path d={`M${roomWidth - 35} ${roomHeight}v-17a17 17 0 0 1 17 17`}
            fill="none" stroke={project.color} strokeWidth="1.5" opacity=".75" />
          <foreignObject x="8" y="5" width={roomWidth - 16} height="26">
            <div className="district-object-name" title={object.label}>{object.label}</div>
          </foreignObject>
        </g>
      );
    })}
    {project.stations.map((kind, index) => {
      const { x, y, width: bayWidth } = stationPosition(project, index);
      return <g key={kind} transform={`translate(${x},${y})`}>
        <rect x={-bayWidth / 2 + 3} y="-18" width={bayWidth - 6} height="34"
          fill={tint('#2d3b30', 14)} stroke={station === kind ? '#fff0b5' : project.color} strokeWidth="2" />
        <Furniture kind={kind} />
        {active.has(kind) && <circle cx="11" cy="-11" r="3" fill="#ffdb83" stroke="#4f3d2c" />}
      </g>;
    })}
    {entryNorth
      ? <path d={`M${doorX - 13} 3h26`} stroke="#d0b482" strokeWidth="5" />
      : <path d={`M${doorX - 12} ${floor + wallHeight - 21}h24v20h-24Z`} fill={glass ? '#1d3038' : '#28352b'} stroke="#d0b482" strokeWidth="2" />}
  </g>;
}

function ObjectMark({ object }: { object: Simulation['objects'][number] }) {
  return (
    <g transform={`translate(${center(object.x)},${center(object.y)})`}>
      {object.kind === 'well'
        ? <>
            <ellipse cy="8" rx="15" ry="7" fill="#26392f" />
            <circle r="13" fill="#a5a891" stroke="#263b33" strokeWidth="2" />
            <circle r="8" fill="#608f86" stroke="#d3dab3" strokeWidth="1.5" />
            <path d="M-5 2q5-4 10-1" fill="none" stroke="#b8dac0" strokeWidth="1.7" />
          </>
        : <>
            <ellipse cy="7" rx="18" ry="10" fill="#23392e" />
            <circle cx="-8" cy="3" r="10" fill="#51765a" />
            <circle cx="7" cy="4" r="11" fill="#51765a" />
            <circle cy="-5" r="12" fill="#799468" />
            <path d="M-5-7q3-5 8-4" fill="none" stroke="#a9b687" strokeWidth="2" strokeLinecap="round" />
          </>}
    </g>
  );
}

type Props = {
  simulation: Simulation;
  selected: Agent | null;
  projectId: string | null;
  station: StationKind | null;
  connectionId: string | null;
  showRoutes: boolean;
  connected: boolean;
  now: number;
  focusRevision: number;
  onSelectProject: (id: string, station?: StationKind) => void;
  onSelectConnection: (id: string) => void;
  onSelectAgent: (agent: Agent) => void;
  onBackgroundClick: () => void;
};

export function SettlementMap({
  simulation, selected, projectId, station, connectionId, showRoutes, connected, now, focusRevision,
  onSelectProject, onSelectConnection, onSelectAgent, onBackgroundClick,
}: Props) {
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setMotion(!preference.matches && document.visibilityState === 'visible');
    update();
    preference.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      preference.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  const layout = districtLayout(simulation);
  const { width, height, roads, buildings, objects, agents, connections } = layout.map;
  const streets = layout.streetSegments.map(({ from, to }) =>
    `M${center(from.x)} ${center(from.y)}L${center(to.x)} ${center(to.y)}`).join(' ');
  const displayedAgent = agents.find(({ id }) => id === selected?.id);
  const route = showRoutes && displayedAgent?.route.length &&
    [displayedAgent.position, ...displayedAgent.route.map(layout.agentCell)]
      .map(({ x, y }) => `${center(x)},${center(y)}`).join(' ');
  const focusedProject = buildings.find((project) => project.id === projectId);
  // Capture the position on selection, without chasing live motion after the user pans.
  const focusedAgent = useMemo(() => displayedAgent ? {
    id: `agent-${displayedAgent.id}-${focusRevision}`,
    x: displayedAgent.position.x - 10, y: displayedAgent.position.y - 10, width: 20, height: 20,
  } : undefined, [selected?.id, focusRevision, width, height]);

  const renderMap = (zoom: number) => (
    <div className="map" data-motion={showRoutes && motion}>
      <svg viewBox={`0 0 ${width * tile} ${height * tile}`} role="img" aria-label="Карта поселения: проекты и агенты Copilot">
        <defs>
          <pattern id="floorboards" width="24" height="12" patternUnits="userSpaceOnUse">
            <rect width="24" height="12" fill="#634c38" />
            <path d="M0 6h24v6H0z" fill="#6a503a" />
            <path d="M0 6h24M0 0h24M7 0v6m8 0v6" stroke="#523e30" fill="none" />
          </pattern>
          <pattern id="asphalt" width="42" height="42" patternUnits="userSpaceOnUse">
            <image href="assets/kenney/asphalt.png" width="42" height="42" />
          </pattern>
          <FacadePatterns />
        </defs>
        <CityTerrain layout={layout} />
        <g className="footpaths">
          <path d={streets} fill="none" stroke="#ead7a6" strokeWidth="36" strokeLinecap="round" strokeLinejoin="round" />
          {roads.map(({ x, y }) => <circle key={cellKey({ x, y })} cx={center(x)} cy={center(y)} r="18" fill="#ead7a6" />)}
          <path d={streets} fill="none" stroke="#344947" strokeWidth="28" strokeLinecap="round" strokeLinejoin="round" />
          {roads.map(({ x, y }) => <circle key={cellKey({ x, y })} cx={center(x)} cy={center(y)} r="14" fill="#344947" />)}
        </g>
        {connections.map((connection) => (
          <ExternalRoad key={connection.id} connection={connection} map={layout.map}
            animate={connected && roadActive(simulation, connection.id === 'web' ? 'internet'
              : connection.id === 'github' ? 'github' : 'vscode', now)}
            motion={motion}
            selected={connection.id === connectionId} />
        ))}
        <Crossings simulation={simulation} projectCell={layout.projectCell} />
        {objects.map((object) => <ObjectMark key={object.id} object={object} />)}
        {buildings.map((project) => {
          const gateX = center(project.gate.x);
          const threshold = (project.gate.y < project.y ? project.y : project.y + project.height) * tile;
          return <g key={project.id}>
            <path d={`M${gateX} ${center(project.gate.y)}V${threshold}`} stroke="#ead7a6" strokeWidth="26" />
            <path d={`M${gateX} ${center(project.gate.y)}V${threshold}`} stroke="#344947" strokeWidth="20" />
          </g>;
        })}
        {[...buildings].sort((a, b) => a.y - b.y).map((project) => {
          const active = new Set(connected ? projectActivity(simulation, project.id).visitors.filter(isWorking)
            .map((agent) => agent.itinerary[agent.destinationIndex].station) : []);
          const props = {
            project, active, selected: project.id === projectId, station: project.id === projectId ? station : null,
          };
          return <ProjectBuilding key={project.id} {...props} objects={layout.districts.get(project.id)!.objects} />;
        })}
        {buildings.map(({ id, gate }) => (
          <rect key={id} x={center(gate.x) - 5} y={center(gate.y) - 5}
            width="10" height="10" rx="1" fill="#827450" stroke="#e0c58c" />
        ))}
        {selected && route ? <polyline points={route} fill="none" stroke={selected.color} strokeWidth="2.5" strokeDasharray="4 4" strokeLinecap="round" /> : null}
        {agents.map((agent) => {
          const activity = agentActivity(agent, now, false);
          const emphasized = agent.id === selected?.id;
          return (
            <g className="agent-marker" key={agent.id} data-agent-id={agent.id}
              data-state={connected ? agent.session.liveState : undefined} style={{
              transform: `translate(${center(agent.position.x)}px, ${center(agent.position.y)}px)`,
            }}>
              <g transform={`scale(${connected && isWorking(agent) ? activeAgentScale : 1})`}>
                {emphasized && <ellipse cy="1" rx="11" ry="4" fill="none" stroke="#fff0b5" strokeWidth="1.5" />}
                <Person color={agent.color} detailed={zoom >= 1.5} />
                {connected && isWorking(agent) && <ellipse className="working-indicator" cy="1" rx="12" ry="5"
                  fill="none" stroke="#b6dca5" strokeWidth="2" />}
                {connected && agent.session.liveState === 'blocked' && <g className="waiting-indicator" transform="translate(-9,-28)">
                  <title>Ждёт разрешения — откройте карточку агента</title>
                  <circle r="5.5" fill="#f1ca84" stroke="#4a3a24" strokeWidth="1" />
                  <text y="3" textAnchor="middle" fontSize="8" fontWeight="800" fill="#292014">!</text>
                </g>}
                {activity && (emphasized || (connected && activity.live)) &&
                  <StatusBubble label={activity.label} live={connected && activity.live} />}
                <ModelBadge model={agent.role} size={13} x={7} y={-29} />
                {zoom >= 1.5 && <text y="12" className="agent-name">{agent.name}</text>}
              </g>
            </g>
          );
        })}
      </svg>
        <div className="map-targets" role="group" aria-label="Проекты, внешние дороги и рабочие места на карте">
          {connections.map((connection) => {
            const { start, end, width: roadWidth } = roadGeometry(connection, layout.map);
            const left = Math.min(start.x, end.x) - (start.y === end.y ? 0 : roadWidth / 2);
            const top = Math.min(start.y, end.y) - (start.x === end.x ? 0 : roadWidth / 2);
            return (
              <button type="button" className="road-hit" key={connection.id} style={{
                left: `${left / (width * tile) * 100}%`, top: `${top / (height * tile) * 100}%`,
                width: `${(Math.abs(end.x - start.x) || roadWidth) / (width * tile) * 100}%`,
                height: `${(Math.abs(end.y - start.y) || roadWidth) / (height * tile) * 100}%`,
              }} aria-label={`Внешняя дорога ${connection.name}`} title={connection.meaning}
                aria-pressed={connectionId === connection.id} onClick={() => onSelectConnection(connection.id)} />
            );
          })}
          {buildings.map((project) => (
            <div className="project-target" key={project.id} data-project-id={project.id} style={{
              left: `${project.x / width * 100}%`, top: `${project.y / height * 100}%`,
              width: `${project.width / width * 100}%`, height: `${project.height / height * 100}%`,
            }}>
              <button type="button" className="project-hit" aria-label={`Здание ${project.name}`}
                title={`${project.name} · Сессий Copilot: ${countFormat.format(project.sessions)} · Этажей: ${buildingStoreys(project.tokensSpent)}`}
                aria-pressed={projectId === project.id && !station}
                onClick={() => onSelectProject(project.id)} />
              {project.stations.map((kind, index) => {
                const { x, y, width: bayWidth } = stationPosition(project, index);
                return (
                  <button type="button" key={kind} className="station-hit"
                    style={{
                      left: `${x / (project.width * tile) * 100}%`, top: `${(y - 1) / (project.height * tile) * 100}%`,
                      width: `${(bayWidth - 6) / (project.width * tile) * 100}%`, height: `${34 / (project.height * tile) * 100}%`,
                    }}
                    title={stationKinds[kind].name} aria-label={`${project.name}: ${stationKinds[kind].name}`}
                    aria-pressed={projectId === project.id && station === kind}
                    onClick={() => onSelectProject(project.id, kind)} />
                );
              })}
            </div>
          ))}
          {agents.map((agent) => {
            const scale = connected && isWorking(agent) ? activeAgentScale : 1;
            return (
            <button type="button" className="agent-hit" key={agent.id}
              data-agent-id={agent.id}
              style={{ left: `${(agent.position.x + 0.5) / width * 100}%`, top: `${(agent.position.y + 0.5) / height * 100}%`,
                width: `${0.7 * scale / width * 100}%`, height: `${0.8 * scale / height * 100}%` }}
              aria-label={`Агент ${agent.name}: ${agent.session.title || modelIdentity(agent.role).label}`}
              title={agent.session.title || `${agent.name} · ${modelIdentity(agent.role).label}`}
              aria-pressed={selected?.id === agent.id && !projectId} onClick={() => onSelectAgent(agent)} />
            );
          })}
        </div>
    </div>
  );

  return (
    <MapViewport columns={width} rows={height} focus={focusedProject ?? focusedAgent}
      onBackgroundClick={onBackgroundClick}>
      {renderMap}
    </MapViewport>
  );
}
