'use client';

import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

interface Row {
  number: string;
  count: number;
  last_seen: string | null;
}

export default function NumberChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(300, data.length * 14)}>
      <BarChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 30 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
        <XAxis dataKey="number" angle={-90} textAnchor="end" interval={0} fontSize={10} />
        <YAxis />
        <Tooltip
          formatter={(v) => `${Number(v)} 次`}
          labelFormatter={(l) => `号码 ${l}`}
        />
        <Bar dataKey="count" fill="#c00" />
      </BarChart>
    </ResponsiveContainer>
  );
}
