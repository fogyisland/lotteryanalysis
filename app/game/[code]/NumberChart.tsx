'use client';

import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

interface Row {
  number: string;
  count: number;
  last_seen: string | null;
}

export default function NumberChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(300, Math.min(440, data.length * 6))}>
      <BarChart data={data} margin={{ top: 12, right: 12, left: 0, bottom: 34 }} barCategoryGap="18%">
        <defs>
          <linearGradient id="freqBarFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="color-mix(in srgb, var(--crimson) 70%, #fff)" />
            <stop offset="55%" stopColor="var(--crimson)" />
            <stop offset="100%" stopColor="color-mix(in srgb, var(--crimson) 84%, #000)" />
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
        <Bar dataKey="count" fill="url(#freqBarFill)" radius={[4, 4, 0, 0]} maxBarSize={22} />
      </BarChart>
    </ResponsiveContainer>
  );
}
