'use client';

import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';

interface Point {
  year: number;
  total_sales_yuan: number | null;
  avg_pool_yuan: number | null;
}

const YI = 1e8;

/** 金额统一换算为「亿元」展示，缺失值显示占位符。 */
function formatYi(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '—';
  return `${(value / YI).toFixed(2)} 亿元`;
}

/** 轴刻度：≥1 亿取整，较小值保留一位小数，避免小数值全部显示成 0亿。 */
function formatAxisYi(value: number): string {
  if (Math.abs(value) >= 1e9) return `${Math.round(value / YI)}亿`;
  return `${(value / YI).toFixed(1)}亿`;
}

function normalizeValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isNaN(numeric) ? null : numeric;
}

function TrendTooltip({ active, payload, label }: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{String(label)} 年</p>
      {payload.map((entry, index) => (
        <p className="chart-tooltip-row" key={`${String(entry.dataKey)}-${index}`}>
          <span className="chart-tooltip-dot" style={{ background: entry.color ?? 'var(--muted)' }} />
          <span className="chart-tooltip-name">{entry.name}</span>
          <span className="chart-tooltip-value">{formatYi(normalizeValue(entry.value))}</span>
        </p>
      ))}
    </div>
  );
}

export default function TrendChart({ data }: { data: Point[] }) {
  return (
    <div className="chart-canvas">
      <ResponsiveContainer width="100%" height={360}>
        <ComposedChart data={data} margin={{ top: 12, right: 6, left: 0, bottom: 4 }}>
          <defs>
            <linearGradient id="trendSalesFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--crimson)" stopOpacity={0.34} />
              <stop offset="100%" stopColor="var(--crimson)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="year"
            tick={{ fill: 'var(--muted)', fontSize: 12 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--border)' }}
            tickMargin={8}
          />
          <YAxis
            yAxisId="sales"
            width={54}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => formatAxisYi(value)}
          />
          <YAxis
            yAxisId="pool"
            orientation="right"
            width={54}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => formatAxisYi(value)}
          />
          <Tooltip content={(props) => <TrendTooltip {...props} />} cursor={{ stroke: 'var(--border-strong)' }} />
          <Area
            yAxisId="sales"
            type="monotone"
            dataKey="total_sales_yuan"
            name="年销量"
            stroke="var(--crimson)"
            strokeWidth={2}
            fill="url(#trendSalesFill)"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
            connectNulls={false}
          />
          <Line
            yAxisId="pool"
            type="monotone"
            dataKey="avg_pool_yuan"
            name="平均奖池"
            stroke="var(--jade)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
            connectNulls={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
