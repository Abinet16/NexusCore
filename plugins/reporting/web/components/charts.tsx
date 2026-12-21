import type { CSSProperties } from 'react';

/**
 * Minimal accessible bar chart (no chart library): one bar per point, colour from the theme tokens. The figure is
 * announced as an image with a text summary; exact values are in each bar's title and in the summary.
 */
export function BarChart({
  label,
  points,
  height = 96,
}: {
  label: string;
  points: readonly { label: string; value: number }[];
  height?: number;
}) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const total = points.reduce((n, p) => n + p.value, 0);
  const wrap: CSSProperties = { display: 'flex', alignItems: 'flex-end', gap: 2, height, width: '100%' };
  return (
    <div role="img" aria-label={`${label}: ${total} in total over ${points.length} days`}>
      <div style={wrap}>
        {points.map((p) => (
          <div
            key={p.label}
            title={`${p.label}: ${p.value}`}
            style={{
              flex: 1,
              minWidth: 1,
              height: `${Math.max(p.value > 0 ? 4 : 1, (p.value / max) * 100)}%`,
              background: p.value > 0 ? 'var(--color-brand)' : 'var(--color-border)',
              borderRadius: 2,
            }}
          />
        ))}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          color: 'var(--color-text-muted)',
          fontSize: 12,
          marginTop: 4,
        }}
      >
        <span>{points[0]?.label ?? ''}</span>
        <span>{points.at(-1)?.label ?? ''}</span>
      </div>
    </div>
  );
}
