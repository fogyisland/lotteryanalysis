'use client';

import { useMemo, useState } from 'react';
import type { ZonesData } from '../../../../lib/analysis';
import { BarList, SummaryChip, TabEmpty, toPolyline } from './_shared';

/**
 * 区间与位置 tab。
 *
 *   - 三分区：1..ceil(mainMax/3) / 中段 / 末段，逐期统计落球个数；
 *   - 和值：当期主号码之和；
 *   - 跨度：当期最大号 - 最小号。
 *
 * 上半部分给出三区整体落球比例与和值/跨度摘要，下半部分是和值、跨度走势图
 * 与逐期明细。
 */

type MetricKey = 'sum' | 'span' | 'zone1' | 'zone2' | 'zone3';

const METRIC_OPTIONS: Array<{
  key: MetricKey;
  label: string;
  pick: (p: ZonesData['points'][number]) => number;
}> = [
  { key: 'sum', label: '和值', pick: (p) => p.sum },
  { key: 'span', label: '跨度', pick: (p) => p.span },
  { key: 'zone1', label: '一区个数', pick: (p) => p.zone1 },
  { key: 'zone2', label: '二区个数', pick: (p) => p.zone2 },
  { key: 'zone3', label: '三区个数', pick: (p) => p.zone3 },
];

export default function ZonesTab({ data }: { data: ZonesData }) {
  const [metricKey, setMetricKey] = useState<MetricKey>('sum');

  const totals = useMemo(() => {
    let zone1 = 0;
    let zone2 = 0;
    let zone3 = 0;
    let sumMin = Number.POSITIVE_INFINITY;
    let sumMax = Number.NEGATIVE_INFINITY;
    let sumAcc = 0;
    let spanMin = Number.POSITIVE_INFINITY;
    let spanMax = Number.NEGATIVE_INFINITY;
    let spanAcc = 0;

    for (const p of data.points) {
      zone1 += p.zone1;
      zone2 += p.zone2;
      zone3 += p.zone3;
      sumAcc += p.sum;
      if (p.sum < sumMin) sumMin = p.sum;
      if (p.sum > sumMax) sumMax = p.sum;
      spanAcc += p.span;
      if (p.span < spanMin) spanMin = p.span;
      if (p.span > spanMax) spanMax = p.span;
    }

    const n = data.points.length;
    return {
      zone1,
      zone2,
      zone3,
      balls: zone1 + zone2 + zone3,
      sumAvg: n > 0 ? sumAcc / n : 0,
      sumMin: n > 0 ? sumMin : 0,
      sumMax: n > 0 ? sumMax : 0,
      spanAvg: n > 0 ? spanAcc / n : 0,
      spanMin: n > 0 ? spanMin : 0,
      spanMax: n > 0 ? spanMax : 0,
    };
  }, [data.points]);

  const metricValues = useMemo(() => {
    const option = METRIC_OPTIONS.find((o) => o.key === metricKey);
    if (!option) return [];
    // points 为 DESC（新→旧），绘图时反转成时间正序
    return [...data.points].reverse().map(option.pick);
  }, [data.points, metricKey]);

  const metricMax = metricValues.reduce((m, v) => Math.max(m, v), 0);
  const metricMin = metricValues.reduce((m, v) => Math.min(m, v), 0);
  const chartWidth = 720;
  const chartHeight = 150;
  const poly = toPolyline(metricValues, chartWidth, chartHeight, metricMin, metricMax);

  const oldestDate = data.points.length > 0 ? data.points[data.points.length - 1]!.draw_date : '';
  const newestDate = data.points.length > 0 ? data.points[0]!.draw_date : '';

  const zoneRows = [
    { name: '一区', value: totals.zone1 },
    { name: '二区', value: totals.zone2 },
    { name: '三区', value: totals.zone3 },
  ].map((row) => ({
    name: row.name,
    value: row.value,
    display:
      row.value +
      '（' +
      (totals.balls > 0 ? ((row.value / totals.balls) * 100).toFixed(1) + '%' : '—') +
      '）',
  }));

  return (
    <div className="tab-card">
      <h3>区间与位置</h3>
      <p className="tab-sub">
        按三分区统计号码落点，并给出和值、跨度两个组合形态指标。区间划分：一区{' '}
        {data.zoneRanges.z1[0]}–{data.zoneRanges.z1[1]}，二区 {data.zoneRanges.z2[0]}–
        {data.zoneRanges.z2[1]}，三区 {data.zoneRanges.z3[0]}–{data.zoneRanges.z3[1]}。
      </p>

      <div className="summary-row">
        <SummaryChip label="统计期数" value={data.points.length} />
        <SummaryChip
          label="和值均值"
          value={data.points.length > 0 ? totals.sumAvg.toFixed(1) : '—'}
        />
        <SummaryChip
          label="和值范围"
          value={data.points.length > 0 ? totals.sumMin + ' - ' + totals.sumMax : '—'}
        />
        <SummaryChip
          label="跨度均值"
          value={data.points.length > 0 ? totals.spanAvg.toFixed(1) : '—'}
        />
        <SummaryChip
          label="跨度范围"
          value={data.points.length > 0 ? totals.spanMin + ' - ' + totals.spanMax : '—'}
        />
      </div>

      <h4>三分区落球分布</h4>
      {data.points.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <BarList
          rows={zoneRows}
          max={totals.balls}
          colorFor={(r) =>
            r.name === '一区' ? 'var(--jade)' : r.name === '二区' ? 'var(--gold)' : 'var(--crimson)'
          }
        />
      )}

      <h4 style={{ marginTop: 24 }}>走势</h4>
      <div className="analysis-tabs" role="tablist" aria-label="区间走势指标" style={{ margin: '8px 0 12px' }}>
        {METRIC_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            role="tab"
            aria-selected={metricKey === opt.key}
            className={metricKey === opt.key ? 'active' : ''}
            onClick={() => setMetricKey(opt.key)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {metricValues.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <div className="chart-frame">
          <p className="chart-title">
            {'左为最旧，右为最新；取值范围 ' + metricMin + ' - ' + metricMax}
          </p>
          <svg
            viewBox={'0 0 ' + chartWidth + ' ' + (chartHeight + 24)}
            width="100%"
            height={chartHeight + 24}
            role="img"
            aria-label="区间与位置走势图"
          >
            <polyline
              points={poly}
              fill="none"
              stroke="var(--gold)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <text x={0} y={chartHeight + 18} fontSize={11} fill="var(--dim)">
              {oldestDate}
            </text>
            <text x={chartWidth} y={chartHeight + 18} fontSize={11} fill="var(--dim)" textAnchor="end">
              {newestDate}
            </text>
          </svg>
        </div>
      )}

      <h4 style={{ marginTop: 24 }}>逐期明细</h4>
      {data.points.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>期号</th>
              <th>日期</th>
              <th className="num">一区</th>
              <th className="num">二区</th>
              <th className="num">三区</th>
              <th className="num">和值</th>
              <th className="num">跨度</th>
            </tr>
          </thead>
          <tbody>
            {data.points.map((p) => (
              <tr key={p.issue}>
                <td><code>{p.issue}</code></td>
                <td>{p.draw_date}</td>
                <td className="num">{p.zone1}</td>
                <td className="num">{p.zone2}</td>
                <td className="num">{p.zone3}</td>
                <td className="num">{p.sum}</td>
                <td className="num">{p.span}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
