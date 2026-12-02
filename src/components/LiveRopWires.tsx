import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

export type RailTone = 'input' | 'ok' | 'warn' | 'error';
export interface RopRail {
  from: string;
  to: string;
  tone: RailTone;
  active: boolean;
  bypass?: boolean;
  overpass?: boolean;
  bus?: boolean;
  label?: string;
  step?: number;
}

interface Point { x: number; y: number }

const TONE_COLOR: Record<RailTone, string> = {
  input: 'var(--rail-input)',
  ok: 'var(--rail-ok)',
  warn: 'var(--rail-warn)',
  error: 'var(--rail-error)',
};

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function railLabelWidth(label: string) {
  return Math.min(186, Math.max(42, label.length * 6 + 14));
}

export function LiveRopWires({
  board,
  rails,
  flightSeq = 0,
  zoom = 1,
  layoutTick = 0,
}: {
  board: RefObject<HTMLDivElement | null>;
  rails: RopRail[];
  flightSeq?: number;
  zoom?: number;
  layoutTick?: number;
}) {
  const [ports, setPorts] = useState<Record<string, Point>>({});
  const svgRef = useRef<SVGSVGElement>(null);
  const orbRef = useRef<SVGCircleElement>(null);
  const lastFlightSeqRef = useRef(0);

  // Passive effect: the parent grid ref is attached only after child layout effects run.
  // A read-only board never re-renders on its own, so measuring in a layout effect would leave it without wires.
  const railsKey = rails.map(rail => `${rail.from}>${rail.to}:${Number(rail.active)}:${rail.label ?? ''}:${Number(Boolean(rail.bus))}:${Number(Boolean(rail.overpass))}`).join('|');
  useEffect(() => {
    const root = board.current;
    if (!root) return;
    const scale = zoom || 1;
    const measure = () => {
      const bounds = root.getBoundingClientRect();
      const next: Record<string, Point> = Object.fromEntries(Array.from(root.querySelectorAll<HTMLElement>('[data-rop-port]')).map(el => {
        const rect = el.getBoundingClientRect();
        return [
          el.dataset.ropPort!,
          {
            x: (rect.left + rect.width / 2 - bounds.left) / scale - root.clientLeft,
            y: (rect.top + rect.height / 2 - bounds.top) / scale - root.clientTop,
          },
        ];
      }));
      setPorts(previous => {
        const keys = Object.keys(next);
        const same = keys.length === Object.keys(previous).length
          && keys.every(key => previous[key]?.x === next[key].x && previous[key]?.y === next[key].y);
        return same ? previous : next;
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const element of root.querySelectorAll('article, section.rop-outcomes, section.rop-errors, [data-rop-port]')) {
      observer.observe(element);
    }
    measure();
    const raf = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [board, railsKey, zoom, layoutTick]);

  useEffect(() => {
    const svg = svgRef.current;
    const orb = orbRef.current;
    if (!svg || !orb || flightSeq <= 0 || flightSeq === lastFlightSeqRef.current) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      lastFlightSeqRef.current = flightSeq;
      orb.style.opacity = '0';
      return;
    }
    const groups = Array.from(svg.querySelectorAll<SVGGElement>('g.rop-wire.is-active'))
      .sort((a, b) => Number(a.dataset.wireStep || 0) - Number(b.dataset.wireStep || 0));
    const segments = groups
      .map(group => {
        const path = group.querySelector<SVGPathElement>('path');
        if (!path || typeof path.getTotalLength !== 'function') return null;
        const length = path.getTotalLength();
        if (!length) return null;
        const tone = (group.dataset.wireTone as RailTone) || 'input';
        return { path, length, color: TONE_COLOR[tone] ?? TONE_COLOR.input };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (!segments.length) {
      orb.style.opacity = '0';
      return;
    }
    lastFlightSeqRef.current = flightSeq;

    const totalDuration = segments.length * 250;
    const lengths = segments.map(segment => segment.length);
    const totalLength = lengths.reduce((sum, len) => sum + len, 0);
    const start = performance.now();
    let rafId = 0;
    orb.style.opacity = '1';

    const stepFrame = (now: number) => {
      const t = Math.min(1, (now - start) / totalDuration);
      let distance = easeInOutCubic(t) * totalLength;
      let current = segments[segments.length - 1];
      for (let i = 0; i < segments.length; i++) {
        if (distance <= lengths[i] || i === segments.length - 1) {
          current = segments[i];
          break;
        }
        distance -= lengths[i];
      }
      const clamped = Math.max(0, Math.min(distance, current.length));
      const point = current.path.getPointAtLength(clamped);
      orb.setAttribute('cx', point.x.toFixed(1));
      orb.setAttribute('cy', point.y.toFixed(1));
      orb.style.fill = current.color;
      orb.style.color = current.color;
      if (t < 1) {
        rafId = requestAnimationFrame(stepFrame);
      } else {
        orb.style.opacity = '0';
      }
    };

    rafId = requestAnimationFrame(stepFrame);
    return () => {
      cancelAnimationFrame(rafId);
      orb.style.opacity = '0';
    };
  }, [flightSeq, railsKey, ports]);

  return <svg ref={svgRef} className="rop-wires" aria-hidden="true">
    {[...rails].sort((a, b) => Number(a.active) - Number(b.active)).map(rail => {
      const start = ports[rail.from];
      const end = ports[rail.to];
      if (!start || !end) return null;
      const mid = start.x + (end.x - start.x) / 2;
      const elbow = Math.min(start.x + 24, mid);
      let path: string;
      let labelX = mid - (rail.label ? railLabelWidth(rail.label) : 0) / 2;
      let labelY = (start.y + end.y) / 2 - 10;
      const labelWidth = rail.label ? railLabelWidth(rail.label) : 0;
      if (rail.overpass) {
        const laneTop = 10;
        const leftX = start.x + 11;
        const rightX = end.x - 9;
        path = `M ${start.x} ${start.y} H ${leftX - 6} Q ${leftX} ${start.y} ${leftX} ${start.y - 6} V ${laneTop + 6} Q ${leftX} ${laneTop} ${leftX + 6} ${laneTop} H ${rightX - 6} Q ${rightX} ${laneTop} ${rightX} ${laneTop + 6} V ${end.y - 6} Q ${rightX} ${end.y} ${rightX + 6} ${end.y} H ${end.x}`;
        labelX = leftX + Math.max(12, (rightX - leftX - labelWidth) / 2);
        labelY = laneTop - 10;
      } else if (rail.bus) {
        const spineX = start.x + Math.max(18, end.x - start.x - 22);
        const deltaY = end.y - start.y;
        if (Math.abs(deltaY) < 4) {
          path = `M ${start.x} ${start.y} H ${end.x}`;
        } else {
          const dy = deltaY > 0 ? 6 : -6;
          path = `M ${start.x} ${start.y} H ${spineX - 6} Q ${spineX} ${start.y} ${spineX} ${start.y + dy} V ${end.y - dy} Q ${spineX} ${end.y} ${spineX + 6} ${end.y} H ${end.x}`;
        }
      } else if (rail.bypass) {
        const dy = end.y >= start.y ? 6 : -6;
        path = Math.abs(end.y - start.y) < 12
          ? `M ${start.x} ${start.y} H ${end.x}`
          : `M ${start.x} ${start.y} H ${elbow} Q ${elbow + 6} ${start.y} ${elbow + 6} ${start.y + dy} V ${end.y - dy} Q ${elbow + 6} ${end.y} ${elbow + 12} ${end.y} H ${end.x}`;
        labelX = Math.max(elbow + 8, end.x - labelWidth - 12);
        labelY = end.y - 10;
      } else {
        const dx = Math.max(36, Math.abs(end.x - start.x) * 0.48);
        path = `M ${start.x} ${start.y} C ${start.x + dx} ${start.y}, ${end.x - dx} ${end.y}, ${end.x} ${end.y}`;
      }
      const step = rail.step ?? 0;
      return <g key={`${rail.from}:${rail.to}`} className={`rop-wire tone-${rail.tone} ${rail.active ? 'is-active' : ''}`}
        data-bypass={rail.bypass || undefined} data-wire-step={step} data-wire-tone={rail.tone} data-wire-to={rail.to}
        style={{ '--rop-step': step } as CSSProperties}>
        <path d={path} />
        <circle cx={start.x} cy={start.y} r={3.5} />
        <polygon points={`${end.x - 4},${end.y} ${end.x - 9},${end.y - 3} ${end.x - 9},${end.y + 3}`} fill="currentColor" />
        <circle cx={end.x} cy={end.y} r={3.5} />
        {rail.label && <foreignObject x={labelX} y={labelY} width={labelWidth} height={21}>
          <div className="rop-wire-label" title={rail.label}>{rail.label}</div>
        </foreignObject>}
      </g>;
    })}
    <circle ref={orbRef} className="rop-flight-orb" r={4.2} cx={-20} cy={-20} />
  </svg>;
}
