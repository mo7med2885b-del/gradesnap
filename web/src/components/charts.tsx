interface Pt {
  label: string;
  value: number;
}

/** Small trend line for cards. */
export function Sparkline({ values, color = "#0f1115" }: { values: number[]; color?: string }) {
  const w = 84;
  const h = 28;
  if (values.length === 0) return <svg width={w} height={h} aria-hidden="true" />;
  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * (w - 6) + 3, h - 4 - (Math.max(0, Math.min(100, v)) / 100) * (h - 8)]);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={xy.map((p) => p.join(",")).join(" ")} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r="3" fill={color} />
    </svg>
  );
}

/** Line chart with a dashed "needs help" line at 70%. */
export function LineChart({ points, height = 170 }: { points: Pt[]; height?: number }) {
  const w = 560;
  const padL = 34;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const iw = w - padL - padR;
  const ih = height - padT - padB;
  const x = (i: number) => padL + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => padT + ih - (Math.max(0, Math.min(100, v)) / 100) * ih;
  const line = points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
  const area = points.length > 1 ? `${x(0)},${padT + ih} ${line} ${x(points.length - 1)},${padT + ih}` : "";
  return (
    <svg viewBox={`0 0 ${w} ${height}`} width="100%" role="img" aria-label="Progress over time" className="linechart">
      {[0, 50, 100].map((g) => (
        <g key={g}>
          <line x1={padL} x2={w - padR} y1={y(g)} y2={y(g)} stroke="#e8ecf2" strokeWidth="1" />
          <text x={padL - 8} y={y(g) + 4} textAnchor="end" fontSize="11" fill="#9aa3b2">{g}</text>
        </g>
      ))}
      <line x1={padL} x2={w - padR} y1={y(70)} y2={y(70)} stroke="#d9a441" strokeWidth="1.5" strokeDasharray="5 5" />
      {area && <polygon points={area} fill="rgba(15,17,21,0.06)" />}
      {points.length > 1 && <polyline points={line} fill="none" stroke="#0f1115" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />}
      {points.map((p, i) => (
        <g key={i}>
          <circle cx={x(i)} cy={y(p.value)} r="5" fill="#fff" stroke="#0f1115" strokeWidth="2.5" />
          <text x={x(i)} y={y(p.value) - 11} textAnchor="middle" fontSize="12" fontWeight="700" fill="#0f1115">{p.value}%</text>
          <text x={x(i)} y={height - 8} textAnchor="middle" fontSize="11" fill="#6b7280">{p.label}</text>
        </g>
      ))}
    </svg>
  );
}
