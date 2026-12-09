'use client';

import type { ReactNode } from 'react';

/** tab 内通用的空态：与 .empty 样式一致，但用于行内小块。 */
export function TabEmpty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/**
 * 顶部指标条。
 */
export function SummaryChip({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="summary-chip">
      <span className="chip-label">{label}</span>
      <span className="chip-value">{value}</span>
    </div>
  );
}

/**
 * 横向比例条列表。`rows` 的 value 决定填充宽度，`max` 为空时按 rows 最大值归一化。
 * 用于区间分布、尾数分布、结构比例等"类别 × 计数"的可视化。
 */
export function BarList({
  rows,
  max,
  colorFor,
}: {
  rows: Array<{ name: string; value: number; display?: string }>;
  max?: number;
  colorFor?: (row: { name: string; value: number }, index: number) => string | undefined;
}) {
  const ceiling = max ?? rows.reduce((m, r) => Math.max(m, r.value), 0);
  if (rows.length === 0) return <TabEmpty>暂无数据</TabEmpty>;
  return (
    <div className="bar-list">
      {rows.map((row, i) => {
        const pct = ceiling > 0 ? Math.max(0, Math.min(100, (row.value / ceiling) * 100)) : 0;
        const custom = colorFor ? colorFor(row, i) : undefined;
        return (
          <div className="bar-row" key={row.name}>
            <span className="bar-name">{row.name}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${pct}%`, background: custom ?? 'var(--jade)' }} />
            </span>
            <span className="bar-val">{row.display ?? row.value}</span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 把 recharts 的笛卡尔坐标点转成 SVG polyline 的 points 串。
 * `height` 为绘图区高度，值域 [0, height]，Y 轴向下增长（SVG 坐标系）。
 */
export function toPolyline(
  values: number[],
  width: number,
  height: number,
  min: number,
  max: number,
): string {
  if (values.length === 0) return '';
  const span = max - min;
  const stepX = values.length > 1 ? width / (values.length - 1) : 0;
  return values
    .map((v, i) => {
      const x = i * stepX;
      const ratio = span > 0 ? (v - min) / span : 0.5;
      const y = height - ratio * height;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
}
