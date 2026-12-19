'use client';

import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { usePrefersReducedMotion } from '@/app/components/usePrefersReducedMotion';

interface Row {
  number: string;
  count: number;
  last_seen: string | null;
}

/** 主号码用朱红，特别号码（蓝球/后区）用玉青，与球面颜色保持一致。 */
export type ChartTone = 'crimson' | 'jade';

const TONE_VAR: Record<ChartTone, string> = {
  crimson: 'var(--crimson)',
  jade: 'var(--jade)',
};

export default function NumberChart({ data, tone = 'crimson' }: { data: Row[]; tone?: ChartTone }) {
  const fillId = `freqBarFill-${tone}`;
  const color = TONE_VAR[tone];
  const reduceMotion = usePrefersReducedMotion();
  return (
    <div
      className="chart-canvas"
      role="img"
      aria-label={`各号码出现次数柱状图，共 ${data.length} 个号码`}
    >
      <ResponsiveContainer width="100%" height={Math.max(300, Math.min(440, data.length * 6))}>
      <BarChart data={data} margin={{ top: 12, right: 12, left: 0, bottom: 34 }} barCategoryGap="18%">
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={`color-mix(in srgb, ${color} 70%, #fff)`} />
            <stop offset="55%" stopColor={color} />
            <stop offset="100%" stopColor={`color-mix(in srgb, ${color} 84%, #000)`} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="2 6" stroke="var(--border)" vertical={false} />
        <XAxis
          dataKey="number"
          angle={-45}
          textAnchor="end"
          interval="preserveStartEnd"
          height={46}
          tick={{ fill: 'var(--muted)', fontSize: 11 }}
          tickLine={false}
          axisLine={{ stroke: 'var(--border)' }}
        />
        <YAxis
          width={42}
          tick={{ fill: 'var(--muted)', fontSize: 11 }}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          formatter={(value) => [`${Number(value)} 次`, '出现次数']}
          labelFormatter={(label) => `号码 ${label}`}
          cursor={{ fill: 'color-mix(in srgb, var(--jade) 8%, transparent)' }}
          contentStyle={{
            background: 'var(--surface-raised)',
            border: '1px solid var(--border-strong)',
            borderRadius: 10,
            color: 'var(--fg)',
            boxShadow: '0 10px 28px rgba(0,0,0,.28)',
            fontSize: 12,
          }}
          labelStyle={{ color: 'var(--muted)', marginBottom: 4 }}
          itemStyle={{ color: 'var(--fg)' }}
        />
        <Bar
          dataKey="count"
          fill={`url(#${fillId})`}
          radius={[4, 4, 0, 0]}
          maxBarSize={22}
          isAnimationActive={!reduceMotion}
        />
      </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
