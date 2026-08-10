'use client';

import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from 'recharts';

interface Point {
  year: number;
  total_sales_yuan: number | null;
  avg_pool_yuan: number | null;
}

export default function TrendChart({ data }: { data: Point[] }) {
  return (
    <ResponsiveContainer width="100%" height={400}>
      <LineChart data={data} margin={{ top: 10, right: 30, left: 10, bottom: 10 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
        <XAxis dataKey="year" />
        <YAxis
          yAxisId="sales"
          tickFormatter={(v) => `${(v / 1e8).toFixed(0)}亿`}
          label={{ value: '年销量', angle: -90, position: 'insideLeft', style: { fontSize: 12 } }}
        />
        <YAxis
          yAxisId="pool"
          orientation="right"
          tickFormatter={(v) => `${(v / 1e8).toFixed(0)}亿`}
          label={{ value: '平均奖池', angle: 90, position: 'insideRight', style: { fontSize: 12 } }}
        />
        <Tooltip
          formatter={(v) => `${(Number(v) / 1e8).toFixed(2)} 亿元`}
          labelFormatter={(l) => `${l} 年`}
        />
        <Legend />
        <Line yAxisId="sales" type="monotone" dataKey="total_sales_yuan" name="年销量" stroke="#c00" dot={false} />
        <Line yAxisId="pool" type="monotone" dataKey="avg_pool_yuan" name="平均奖池" stroke="#06c" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
