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
import { formatMoney, type TrendBucket, type TrendGranularity } from '@/app/lib/trend';
import { usePrefersReducedMotion } from '@/app/components/usePrefersReducedMotion';

/**
 * 趋势图：左轴销售额、右轴平均奖池。
 *
 * 数据值统一用「分」传给 recharts（与数据库一致），只在刻度/提示里换算，
 * 避免在服务端与客户端做两套单位。缺失值保持 null，让折线断开（不画成 0）。
 */

interface ChartPoint {
  key: string;
  label: string;
  shortLabel: string;
  salesCents: number | null;
  poolCents: number | null;
}

const SALES_NAME: Record<TrendGranularity, string> = {
  year: '年度销量',
  month: '月度销量',
  draw: '单期销量',
};

/** 轴刻度：金额从「分」自适应亿/万/元，刻度文字尽量短。 */
function formatAxisMoney(cents: number): string {
  const yuan = cents / 100;
  const yi = yuan / 1e8;
  if (Math.abs(yi) >= 1) return `${yi.toFixed(Math.abs(yi) >= 10 ? 0 : 1)}亿`;
  const wan = yuan / 1e4;
  if (Math.abs(wan) >= 1) return `${wan.toFixed(Math.abs(wan) >= 10 ? 0 : 1)}万`;
  return `${Math.round(yuan)}`;
}

function normalizeValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isNaN(numeric) ? null : numeric;
}

function TrendTooltip({ active, payload }: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = (payload[0] as unknown as { payload?: ChartPoint } | undefined)?.payload;
  return (
    <div className="chart-tooltip">
      <p className="chart-tooltip-title">{point?.label ?? '—'}</p>
      {payload.map((entry, index) => (
        <p className="chart-tooltip-row" key={`${String(entry.dataKey)}-${index}`}>
          <span className="chart-tooltip-dot" style={{ background: entry.color ?? 'var(--muted)' }} />
          <span className="chart-tooltip-name">{entry.name}</span>
          <span className="chart-tooltip-value">{formatMoney(normalizeValue(entry.value))}</span>
        </p>
      ))}
    </div>
  );
}

export default function TrendChart({
  data,
  granularity,
}: {
  data: TrendBucket[];
  granularity: TrendGranularity;
}) {
  const points: ChartPoint[] = data.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    shortLabel: bucket.shortLabel,
    salesCents: bucket.salesTotalCents,
    poolCents: bucket.avgPoolCents,
  }));
  const animate = points.length <= 60;
  const reduceMotion = usePrefersReducedMotion();
  const ariaLabel = `${SALES_NAME[granularity]}与平均奖池趋势图，共 ${points.length} 个数据点`
    + (points.length > 0 ? `，${points[0]?.label ?? ''} 至 ${points[points.length - 1]?.label ?? ''}` : '');

  return (
    <div className="chart-canvas" role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height={360}>
        <ComposedChart data={points} margin={{ top: 12, right: 6, left: 0, bottom: 4 }}>
          <defs>
            <linearGradient id="trendSalesFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--crimson)" stopOpacity={0.34} />
              <stop offset="100%" stopColor="var(--crimson)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="shortLabel"
            tick={{ fill: 'var(--muted)', fontSize: 12 }}
            tickLine={false}
            axisLine={{ stroke: 'var(--border)' }}
            tickMargin={8}
            minTickGap={28}
            interval="preserveStartEnd"
          />
          <YAxis
            yAxisId="sales"
            width={58}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => formatAxisMoney(value)}
          />
          <YAxis
            yAxisId="pool"
            orientation="right"
            width={58}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => formatAxisMoney(value)}
          />
          <Tooltip content={(props) => <TrendTooltip {...props} />} cursor={{ stroke: 'var(--border-strong)' }} />
          <Area
            yAxisId="sales"
            type="monotone"
            dataKey="salesCents"
            name={SALES_NAME[granularity]}
            stroke="var(--crimson)"
            strokeWidth={2}
            fill="url(#trendSalesFill)"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
            connectNulls={false}
            isAnimationActive={animate && !reduceMotion}
          />
          <Line
            yAxisId="pool"
            type="monotone"
            dataKey="poolCents"
            name="平均奖池"
            stroke="var(--jade)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 0 }}
            connectNulls={false}
            isAnimationActive={animate && !reduceMotion}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
