import { gutter } from './MapViewport.tsx';
import type { districtLayout } from './districtLayout.ts';

const tile = 42;
const blockWidth = 420;
const blockHeight = 350;
const center = (coordinate: number) => (coordinate + 0.5) * tile;

function Trees({ positions }: { positions: [number, number][] }) {
  return <>{positions.map(([x, y], index) =>
    <use key={index} href="#city-tree" x={x} y={y} transform={`rotate(${index * 37} ${x} ${y})`} />)}</>;
}

function Neighborhood({ variant }: { variant: number }) {
  const edgeTrees: [number, number][] = [[16, 24], [16, 65], [16, 138], [224, 24], [224, 65], [224, 138]];
  return <g>
    <rect x="8" y="8" width="224" height="184" rx="5" fill={variant === 2 ? '#83a65f' : '#769856'} />
    {variant === 0 && <>
      <path d="M35 20v160m170-160v160M35 100h170" stroke="#d7c7a0" strokeWidth="9" />
      {[[61, 38], [144, 38], [61, 122], [144, 122]].map(([x, y], index) =>
        <use key={index} href="#city-house" x={x} y={y} />)}
      <Trees positions={[[110, 62], [110, 150], [21, 108], [217, 108]]} />
    </>}
    {variant === 1 && <>
      <path d="M30 40C120 5 208 48 187 107S75 195 39 154S114 86 205 154"
        fill="none" stroke="#d8cba6" strokeWidth="13" />
      <path d="M94 61C121 31 175 52 162 88S132 98 119 126S67 137 70 111S70 89 94 61Z"
        fill="#dfcf9c" />
      <path d="M98 66C122 43 163 58 153 86S124 95 112 121S77 131 78 110S77 90 98 66Z"
        fill="#63b8bf" stroke="#c4e4d9" strokeWidth="2" />
      <path d="M96 91q13-6 26 0m-31 25q9-5 18 0m19-42q8-4 15 0"
        fill="none" stroke="#91d0ce" strokeWidth="2" />
      <Trees positions={[[35, 25], [65, 25], [195, 28], [207, 75], [195, 120], [171, 167], [85, 161], [28, 106], [38, 177]]} />
      <use href="#city-bench" x="46" y="66" />
      <use href="#city-bench" x="156" y="143" />
    </>}
    {variant === 2 && <>
      <rect x="28" y="32" width="184" height="136" rx="64" fill="#c89679" stroke="#e6d4b1" strokeWidth="3" />
      <rect x="34" y="38" width="172" height="124" rx="59" fill="none" stroke="#e9c1a5" strokeWidth="2" />
      <rect x="40" y="44" width="160" height="112" rx="53" fill="none" stroke="#e9c1a5" strokeWidth="2" />
      <rect x="64" y="51" width="112" height="98" fill="#74a94e" stroke="#f4edce" strokeWidth="2" />
      <path d="M92 52v96m28-96v96m28-96v96" stroke="#80b657" strokeWidth="13" />
      <path d="M120 51v98M64 76h18v48H64m112-48h-18v48h18M64 90h8v20h-8m112-20h-8v20h8"
        fill="none" stroke="#f4edce" strokeWidth="1.5" />
      <circle cx="120" cy="100" r="15" fill="none" stroke="#f4edce" strokeWidth="1.5" />
      <use href="#city-bench" x="72" y="17" />
      <use href="#city-bench" x="145" y="176" />
      <Trees positions={[[17, 26], [223, 27], [17, 176], [223, 176]]} />
    </>}
    {variant === 3 && <>
      <rect x="40" y="24" width="160" height="152" rx="4" fill="#d6d0b9" />
      <rect x="49" y="33" width="142" height="134" fill="#4f595c" />
      <path d="M118 34v132" stroke="#e9d5a1" strokeWidth="2" strokeDasharray="7 7" />
      {[50, 78, 106, 134].map((y, index) => <g key={y}>
        <path d={`M50 ${y + 23}h43m54 0h43`} stroke="#dfdfcd" strokeWidth="2" />
        <image href={`assets/kenney/${['car_blue_small_1', 'car_red_small_3', 'car_green_small_2', 'car_black_small_4'][index]}.png`}
          x="64" y={y - 3} width="17" height="29" transform={`rotate(90 72.5 ${y + 11.5})`} />
        <image href={`assets/kenney/${['car_green_small_2', 'car_blue_small_1', 'car_black_small_4', 'car_red_small_3'][index]}.png`}
          x="157" y={y - 3} width="17" height="29" transform={`rotate(90 165.5 ${y + 11.5})`} />
      </g>)}
      <Trees positions={edgeTrees} />
    </>}
    {variant === 4 && <>
      <rect x="32" y="25" width="176" height="150" rx="6" fill="#dfd1a7" />
      <rect x="49" y="39" width="79" height="122" rx="24" fill="#67c0cb" stroke="#f4e9ce" strokeWidth="4" />
      <path d="M58 67h61m-61 22h61m-61 22h61m-61 22h61" stroke="#d3e9dd" strokeWidth="1.5" strokeDasharray="4 3" />
      <use href="#city-house" x="145" y="42" />
      {[85, 117, 149].map((y) => <g key={y}>
        <rect x="147" y={y - 3} width="28" height="10" rx="2" fill="#f3e5c4" />
        <circle cx="188" cy={y} r="9" fill="#d59065" />
        <path d={`M179 ${y}h18m-9-9v18`} stroke="#f7e6bf" strokeWidth="3" />
      </g>)}
      <Trees positions={[[20, 32], [219, 34], [20, 168], [219, 168]]} />
    </>}
    {variant === 5 && <>
      <path d="M120 8v184M8 100h224" stroke="#d6c8a4" strokeWidth="15" />
      <circle cx="120" cy="100" r="36" fill="#d9cfb1" stroke="#eee1c0" strokeWidth="3" />
      <circle cx="120" cy="100" r="25" fill="#73b8bd" stroke="#f1e5cc" strokeWidth="4" />
      <circle cx="120" cy="100" r="9" fill="#b9d8d0" />
      <path d="M120 89v22m-11-11h22" stroke="#e5efe1" strokeWidth="2" />
      <Trees positions={[[38, 36], [73, 57], [186, 35], [167, 58], [40, 161], [76, 143], [185, 162], [164, 141]]} />
      <use href="#city-bench" x="45" y="80" />
      <use href="#city-bench" x="169" y="115" />
      <rect x="31" y="119" width="27" height="14" rx="7" fill="#b97e64" />
      <rect x="179" y="68" width="27" height="14" rx="7" fill="#d1b568" />
    </>}
    {variant === 6 && <>
      <rect x="34" y="26" width="172" height="148" fill="#d6c8a8" />
      <rect x="41" y="33" width="78" height="134" fill="#7aabb0" stroke="#f0e3c6" strokeWidth="2" />
      <rect x="126" y="33" width="73" height="134" fill="#bd876e" stroke="#f0e3c6" strokeWidth="2" />
      <path d="M42 100h76m9 0h71M54 46h52v108H54zM139 46h47v108h-47zM54 78h52v44H54m85-44h47v44h-47"
        fill="none" stroke="#f2e7c8" strokeWidth="1.5" />
      <Trees positions={edgeTrees} />
    </>}
  </g>;
}

export function CityTerrain({ layout }: { layout: ReturnType<typeof districtLayout> }) {
  const { width, height, buildings, connections, objects } = layout.map;
  const left = -gutter * width * tile;
  const right = (1 + gutter) * width * tile;
  const bottom = height * tile;
  const firstColumn = Math.floor(left / blockWidth);
  const lastColumn = Math.ceil(right / blockWidth);
  const rows = Math.ceil(bottom / blockHeight);
  const streets = layout.streetSegments.map(({ from, to }) =>
    `M${center(from.x)} ${center(from.y)}L${center(to.x)} ${center(to.y)}`).join(' ');
  const blocks = Array.from({ length: (lastColumn - firstColumn) * rows }, (_, index) => {
    const column = firstColumn + index % (lastColumn - firstColumn);
    const row = Math.floor(index / (lastColumn - firstColumn));
    const hash = ((column * 73856093) ^ (row * 19349663)) >>> 0;
    return { x: column * blockWidth, y: row * blockHeight, variant: hash % 7 };
  });
  return <g className="terrain" aria-hidden="true" pointerEvents="none">
    <defs>
      <g id="city-tree">
        <ellipse cx="4" cy="6" rx="12" ry="10" fill="#385e3d" opacity=".3" />
        <path d="M-3 4h6v10h-6z" fill="#89734c" />
        <path d="M-11 1C-18-9-10-17-3-14C3-22 17-13 13-5C23 5 10 16 3 10C-6 17-17 9-11 1Z"
          fill="#4e8049" stroke="#436f42" strokeWidth="1" />
        <path d="M-8-4C-9-12 0-14 4-10C11-12 14-3 8 0C1 5-5 3-8-4Z" fill="#78a659" />
      </g>
      <g id="city-house">
        <rect x="4" y="7" width="47" height="39" rx="1" fill="#38503c" opacity=".3" />
        <rect x="0" y="0" width="44" height="38" fill="#ead4ad" />
        <path d="M-3-3h50v43H-3z" fill="#ac7257" />
        <path d="M-3-3 22 11 47-3M-3 40 22 25 47 40" fill="#c58a66" />
        <path d="M22 11v14" stroke="#825642" strokeWidth="2" />
        <rect x="31" y="5" width="6" height="7" fill="#e8cfac" stroke="#825642" />
        <rect x="16" y="38" width="10" height="5" fill="#e1c69b" />
      </g>
      <g id="city-bench">
        <path d="M1 0v10m18-10v10" stroke="#485447" strokeWidth="2" />
        <path d="M0 2h20m-20 4h20" stroke="#ad7953" strokeWidth="3" />
      </g>
      {Array.from({ length: 7 }, (_, variant) =>
        <g key={variant} id={`city-neighborhood-${variant}`}><Neighborhood variant={variant} /></g>)}
      <mask id="city-clearance" maskUnits="userSpaceOnUse" x={left} y="0" width={right - left} height={bottom}>
        <rect x={left} width={right - left} height={bottom} fill="white" />
        {buildings.map((building) => <g key={building.id} fill="black">
          <rect x={building.x * tile - 26} y={building.y * tile - 26}
            width={building.width * tile + 52} height={building.height * tile + 52} rx="18" />
          <path d={`M${center(building.gate.x)} ${center(building.gate.y)}V${(building.gate.y < building.y ? building.y : building.y + building.height) * tile}`}
            fill="none" stroke="black" strokeWidth="42" />
        </g>)}
        <path d={streets} fill="none" stroke="black" strokeWidth="62" strokeLinecap="round" strokeLinejoin="round" />
        {connections.map(({ id, from, to }) => <path key={id}
          d={from.y === to.y ? `M${left} ${center(from.y)}H${right}` : `M${center(from.x)} 0V${bottom}`}
          stroke="black" strokeWidth="80" />)}
        {objects.map(({ id, x, y }) => <circle key={id} cx={center(x)} cy={center(y)} r="30" fill="black" />)}
      </mask>
    </defs>
    <rect x={left} width={right - left} height={bottom} fill="#76905a" />
    <g mask="url(#city-clearance)">
      <rect x={left} width={right - left} height={bottom} fill="#505c5c" />
      {blocks.map(({ x, y, variant }) => <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
        <rect x="32" y="32" width={blockWidth - 64} height={blockHeight - 64} rx="4"
          fill="#d5cbb0" stroke="#eee0bf" strokeWidth="2" />
        <use href={`#city-neighborhood-${variant}`} transform="translate(37 37) scale(1.4417 1.38)" />
        <path d={`M${blockWidth - 1} 40v${blockHeight - 80}M40 ${blockHeight - 1}h${blockWidth - 80}`}
          fill="none" stroke="#eee5cf" strokeWidth="2" strokeDasharray="13 12" />
        {[0, blockWidth - 25].map((crossingX) => <path key={crossingX}
          d={`M${crossingX} 12h25m-25 7h25m-25 ${blockHeight - 38}h25m-25 7h25`}
          stroke="#eee5cf" strokeWidth="3" />)}
      </g>)}
    </g>
  </g>;
}
