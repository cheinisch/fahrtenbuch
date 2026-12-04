import { useEffect, useRef, useState } from "react";

const HEIGHT = 220;
const PAD = { top: 12, right: 12, bottom: 28, left: 44 };

/** Verbrauch je Volltankung über die Zeit (eine Einheit je Diagramm). */
export default function ConsumptionChart({ points, label, formatValue, formatDate }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(600);
  const [active, setActive] = useState(null);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  const times = points.map((point) => Date.parse(`${point.date}T00:00:00Z`));
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  // Runde Achsenschritte (1, 2, 5 × Zehnerpotenz)
  const raw = (high - low || 1) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((factor) => factor * magnitude >= raw) * magnitude;
  const min = Math.max(0, Math.floor(low / step) * step);
  const max = Math.max(min + step, Math.ceil(high / step) * step);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => min + index * step);

  const first = times[0];
  const span = times[times.length - 1] - first;
  const x = (time) => PAD.left + (span ? (time - first) / span : 0.5) * (width - PAD.left - PAD.right);
  const y = (value) => PAD.top + (1 - (value - min) / (max - min)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = points.map((point, index) => `${index ? "L" : "M"}${x(times[index])},${y(point.value)}`).join(" ");

  function hover(event) {
    const position = event.clientX - event.currentTarget.getBoundingClientRect().left;
    let nearest = 0;
    times.forEach((time, index) => {
      if (Math.abs(x(time) - position) < Math.abs(x(times[nearest]) - position)) nearest = index;
    });
    setActive(nearest);
  }

  const point = active == null ? null : points[active];

  return (
    <div ref={ref} className="relative mt-4">
      <svg width={width} height={HEIGHT} role="img" aria-label={label} className="block touch-pan-y" onPointerMove={hover} onPointerDown={hover} onPointerLeave={() => setActive(null)}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} className="stroke-fb-border" />
            <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" className="fill-fb-muted text-[11px]">{formatValue(tick)}</text>
          </g>
        ))}
        <text x={PAD.left} y={HEIGHT - 8} className="fill-fb-muted text-[11px]">{formatDate(points[0].date)}</text>
        <text x={width - PAD.right} y={HEIGHT - 8} textAnchor="end" className="fill-fb-muted text-[11px]">{formatDate(points[points.length - 1].date)}</text>
        {point && <line x1={x(times[active])} x2={x(times[active])} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="stroke-fb-muted" strokeDasharray="3 3" />}
        <path d={path} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-fb-accent" />
        {points.map((entry, index) => (
          <circle key={entry.id} cx={x(times[index])} cy={y(entry.value)} r={index === active ? 5 : points.length > 60 ? 2 : 3} className="fill-fb-accent" />
        ))}
      </svg>
      {point && (
        <div className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-lg border border-fb-border bg-fb-main px-3 py-1.5 text-xs shadow" style={{ left: Math.min(width - 80, Math.max(80, x(times[active]))) }}>
          <span className="text-fb-muted">{formatDate(point.date)}</span> <span className="font-semibold">{formatValue(point.value)} {label}</span>
        </div>
      )}
    </div>
  );
}
