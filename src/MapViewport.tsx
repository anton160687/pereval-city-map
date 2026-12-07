import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';

const minZoom = 1;
const maxZoom = 8;
const step = 0.25;
type Point = { x: number; y: number };
type Size = { width: number; height: number };
// Free space on each side of the map, as a fraction of the map width, so it can be panned horizontally.
export const gutter = 0.75;
export const span = 1 + 2 * gutter;

// Map width (as a multiple of the viewport width) at which the map fully covers the viewport.
const coverScale = (size: Size, columns: number, rows: number) =>
  size.width > 0 ? Math.max(1, size.height * columns / rows / size.width) : 1;

export function MapViewport({ columns, rows, focus, onBackgroundClick, children }: {
  columns: number;
  rows: number;
  focus?: { id: string; x: number; y: number; width: number; height: number };
  onBackgroundClick?: () => void;
  children: (zoom: number) => ReactNode;
}) {
  const [zoom, setZoom] = useState(minZoom);
  const [size, setSize] = useState<Size | null>(null);
  const [dragging, setDragging] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const nextScroll = useRef<ScrollToOptions | null>(null);
  const drag = useRef<{ pointer: number; origin: Point; scroll: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const latest = useRef({ zoom, size });
  latest.current = { zoom, size };
  const grid = useRef({ columns, rows });
  // Horizontal center of the view as a fraction of the scrollable width.
  const anchor = useRef(0.5);
  const focusId = focus?.id;
  const cover = size ? coverScale(size, columns, rows) : 1;
  const scale = zoom * cover;

  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const measure = () => {
      const next = { width: frame.clientWidth, height: frame.clientHeight };
      const { zoom: current, size: previous } = latest.current;
      const regridded = grid.current.columns !== columns || grid.current.rows !== rows;
      grid.current = { columns, rows };
      if (previous && previous.width > 0 && regridded) {
        // The browser has already clamped the scroll to the new extent, so restore the last horizontal center.
        nextScroll.current = {
          left: anchor.current * next.width * current * coverScale(next, columns, rows) * span - next.width / 2,
          top: frame.scrollTop,
        };
      } else if (previous && previous.width === next.width && previous.height === next.height) {
        return;
      } else if (previous && previous.width > 0) {
        const oldWidth = previous.width * current * coverScale(previous, columns, rows);
        const newWidth = next.width * current * coverScale(next, columns, rows);
        const oldHeight = oldWidth * rows / columns;
        const newHeight = newWidth * rows / columns;
        nextScroll.current = {
          left: (frame.scrollLeft + previous.width / 2) / oldWidth * newWidth - next.width / 2,
          top: (frame.scrollTop + previous.height / 2) / oldHeight * newHeight - next.height / 2,
        };
      } else {
        const mapWidth = next.width * current * coverScale(next, columns, rows);
        nextScroll.current = {
          left: (mapWidth * span - next.width) / 2,
          top: (mapWidth * rows / columns - next.height) / 2,
        };
      }
      setSize(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [columns, rows]);

  const ready = size !== null && size.width > 0;
  useEffect(() => {
    const frame = viewport.current;
    if (!frame || !focus || !size || !ready) return;
    const fit = Math.min(size.width / focus.width, size.height / focus.height) * 0.85 * columns / size.width;
    const next = Math.min(maxZoom, Math.max(minZoom, fit / cover));
    const mapWidth = size.width * next * cover;
    const tile = mapWidth / columns;
    nextScroll.current = {
      left: mapWidth * gutter + (focus.x + focus.width / 2) * tile - size.width / 2,
      top: (focus.y + focus.height / 2) * tile - size.height / 2,
    };
    setZoom(next);
    if (next === zoom) {
      frame.scrollTo(nextScroll.current);
      nextScroll.current = null;
    }
  }, [focusId, ready, focus?.x, focus?.y, focus?.width, focus?.height, columns, rows]);

  const changeZoom = useCallback((requested: number, point?: Point) => {
    const frame = viewport.current;
    const next = Math.min(maxZoom, Math.max(minZoom, requested));
    if (!frame || next === zoom) return;
    const { x, y } = point ?? { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    const factor = next / zoom;
    nextScroll.current = {
      left: (frame.scrollLeft + x) * factor - x,
      top: (frame.scrollTop + y) * factor - y,
    };
    setZoom(next);
  }, [zoom]);

  useLayoutEffect(() => {
    if (nextScroll.current) viewport.current?.scrollTo(nextScroll.current);
    nextScroll.current = null;
  }, [zoom, size]);

  useEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      const bounds = frame.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      changeZoom(zoom * Math.exp(-delta * 0.0025), { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [changeZoom, zoom]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    drag.current = {
      pointer: event.pointerId, origin: { x: event.clientX, y: event.clientY },
      scroll: { x: event.currentTarget.scrollLeft, y: event.currentTarget.scrollTop }, moved: false,
    };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !(event.buttons & 1)) return;
    const dx = event.clientX - active.origin.x;
    const dy = event.clientY - active.origin.y;
    if (!active.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      active.moved = true;
      suppressClick.current = true;
      setDragging(true);
    }
    event.currentTarget.scrollTo(active.scroll.x - dx, active.scroll.y - dy);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  const percentage = Math.round(zoom * 100);
  return <>
    <header className="panel-head">
      <div className="map-heading">
        <h2 id="map-title" className="map-title" aria-label="Карта проектов">
          <span className="map-title-icon" role="img" tabIndex={0} aria-label="Карта проектов"
            aria-describedby="map-title-tooltip">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m2.5 5 5-2.5 5 2.5 5-2.5v12.5l-5 2.5-5-2.5-5 2.5V5Z" />
              <path d="M7.5 2.5V15m5-12.5V15" />
            </svg>
            <span className="map-title-tooltip" role="tooltip" id="map-title-tooltip">
              Карта проектов. Размер здания — по числу сессий Copilot, этажность — по токенам.
            </span>
          </span>
        </h2>
      </div>
      <div className="map-controls">
        <div className="map-zoom" role="group" aria-label="Масштаб карты">
          <button type="button" aria-label="Отдалить карту" title="Отдалить карту"
            disabled={zoom === minZoom} onClick={() => changeZoom(zoom - step)}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" /></svg>
          </button>
          <button type="button" className="zoom-reset" aria-label={`Масштаб ${percentage}%. Сбросить масштаб`}
            title="Сбросить масштаб" onClick={() => changeZoom(minZoom)}>{percentage}%</button>
          <button type="button" aria-label="Приблизить карту" title="Приблизить карту"
            disabled={zoom === maxZoom} onClick={() => changeZoom(zoom + step)}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8M8 4v8" /></svg>
          </button>
        </div>
      </div>
    </header>
    <div className="scene" style={{ '--columns': columns, '--rows': rows } as CSSProperties}>
      <div className="map-viewport" ref={viewport} tabIndex={0} role="region"
        aria-label="Область карты. Колесо меняет масштаб; перетаскивание или стрелки перемещают карту."
        data-dragging={dragging}
        onScroll={({ currentTarget: frame }) => {
          anchor.current = (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth;
        }}
        onPointerDown={startDrag} onPointerMove={moveDrag}
        onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onClickCapture={(event) => {
          if (suppressClick.current && event.detail !== 0) {
            event.stopPropagation();
            suppressClick.current = false;
          }
        }}
        onClick={(event) => {
          if (!(event.target instanceof Element && event.target.closest('button'))) onBackgroundClick?.();
        }}>
        <div className="map-stage" style={{ width: `${scale * span * 100}%`, paddingInline: `${scale * gutter * 100}%` }}>
          {children(scale)}
        </div>
      </div>
    </div>
  </>;
}
