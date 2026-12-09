'use client';

import { useMemo, useState } from 'react';
import type { StructureData } from '../../../../lib/analysis';
import { BarList, SummaryChip, TabEmpty, toPolyline } from './_shared';

/**
 * 数学与结构特征 tab。
 *
 * 四类结构比例，均按"主号码个数"归一：
 *   - 奇偶：奇数 / 偶数
 *   - 大小：以 midpoint = ceil(mainMax / 2) 为界，大于 midpoint 记大
 *   - 质合：质数（PRIMES 表）/ 合数（1 视为合数，见 analysis.ts 注释）
 *   - 012 路：号码 % 3 的余数分布
 *
 * 上半部分是聚合比例条，下半部分是结构走势折线 + 逐期明细。
 */

type TrendKey = 'odd' | 'big' | 'prime' | 'mod1';

const TREND_OPTIONS: Array<{
  key: TrendKey;
  label: string;
  pick: (p: StructureData['points'][number]) => number;
}> = [
  { key: 'odd', label: '奇数个数', pick: (p) => p.oddCount },
  { key: 'big', label: '大号个数', pick: (p) => p.bigCount },
  { key: 'prime', label: '质数个数', pick: (p) => p.primeCount },
  { key: 'mod1', label: '1 路个数', pick: (p) => p.mod1 },
];

export default function StructureTab({ data }: { data: StructureData }) {
  const [trendKey, setTrendKey] = useState<TrendKey>('odd');

  const totals = useMemo(() => {
    const acc = {
      odd: 0, even: 0, big: 0, small: 0,
      prime: 0, composite: 0, mod0: 0, mod1: 0, mod2: 0,
    };
    for (const p of data.points) {
      acc.odd += p.oddCount;
      acc.even += p.evenCount;
      acc.big += p.bigCount;
      acc.small += p.smallCount;
      acc.prime += p.primeCount;
      acc.composite += p.compositeCount;
      acc.mod0 += p.mod0;
      acc.mod1 += p.mod1;
      acc.mod2 += p.mod2;
    }
    return acc;
  }, [data.points]);

  const totalBalls = totals.odd + totals.even;

  function ratio(value: number): string {
    return totalBalls > 0 ? ((value / totalBalls) * 100).toFixed(1) + '%' : '—';
  }

  const trendValues = useMemo(() => {
    const option = TREND_OPTIONS.find((o) => o.key === trendKey);
    if (!option) return [];
    // points 为 DESC（新→旧），绘图时反转成时间正序
    return [...data.points].reverse().map(option.pick);
  }, [data.points, trendKey]);

  const trendMax = trendValues.reduce((m, v) => Math.max(m, v), 0);
  const trendMin = trendValues.reduce((m, v) => Math.min(m, v), 0);
  const chartWidth = 720;
  const chartHeight = 140;
  const poly = toPolyline(trendValues, chartWidth, chartHeight, trendMin, trendMax);

  const oldestDate = data.points.length > 0 ? data.points[data.points.length - 1]!.draw_date : '';
  const newestDate = data.points.length > 0 ? data.points[0]!.draw_date : '';

  return (
    <div className="tab-card">
      <h3>数学与结构特征</h3>
      <p className="tab-sub">
        从奇偶、大小、质合、012 路四个维度刻画号码组合的结构形态。大小分界点为 {data.midpoint}。
      </p>

      <div className="summary-row">
        <SummaryChip label="统计期数" value={data.points.length} />
        <SummaryChip
          label="大小分界"
          value={'1-' + data.midpoint + ' 小 / ' + (data.midpoint + 1) + '+ 大'}
        />
        <SummaryChip label="号码总数" value={totalBalls} />
      </div>

      <h4>整体结构比例</h4>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
        <div>
          <p className="muted">奇偶</p>
          <BarList
            rows={[
              { name: '奇数', value: totals.odd, display: totals.odd + '（' + ratio(totals.odd) + '）' },
              { name: '偶数', value: totals.even, display: totals.even + '（' + ratio(totals.even) + '）' },
            ]}
            max={totalBalls}
            colorFor={(r) => (r.name === '奇数' ? 'var(--amber)' : 'var(--jade)')}
          />
        </div>
        <div>
          <p className="muted">大小</p>
          <BarList
            rows={[
              { name: '大号', value: totals.big, display: totals.big + '（' + ratio(totals.big) + '）' },
              { name: '小号', value: totals.small, display: totals.small + '（' + ratio(totals.small) + '）' },
            ]}
            max={totalBalls}
            colorFor={(r) => (r.name === '大号' ? 'var(--crimson)' : 'var(--emerald)')}
          />
        </div>
        <div>
          <p className="muted">质合</p>
          <BarList
            rows={[
              { name: '质数', value: totals.prime, display: totals.prime + '（' + ratio(totals.prime) + '）' },
              { name: '合数', value: totals.composite, display: totals.composite + '（' + ratio(totals.composite) + '）' },
            ]}
            max={totalBalls}
            colorFor={(r) => (r.name === '质数' ? 'var(--gold)' : 'var(--jade-dark)')}
          />
        </div>
        <div>
          <p className="muted">012 路（号码 % 3）</p>
          <BarList
            rows={[
              { name: '0 路', value: totals.mod0, display: totals.mod0 + '（' + ratio(totals.mod0) + '）' },
              { name: '1 路', value: totals.mod1, display: totals.mod1 + '（' + ratio(totals.mod1) + '）' },
              { name: '2 路', value: totals.mod2, display: totals.mod2 + '（' + ratio(totals.mod2) + '）' },
            ]}
            max={totalBalls}
          />
        </div>
      </div>

      <h4 style={{ marginTop: 24 }}>结构走势</h4>
      <div className="analysis-tabs" role="tablist" aria-label="结构走势指标" style={{ margin: '8px 0 12px' }}>
        {TREND_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            role="tab"
            aria-selected={trendKey === opt.key}
            className={trendKey === opt.key ? 'active' : ''}
            onClick={() => setTrendKey(opt.key)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {trendValues.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <div className="chart-frame">
          <p className="chart-title">
            {'左为最旧，右为最新；取值范围 ' + trendMin + ' - ' + trendMax}
          </p>
          <svg
            viewBox={'0 0 ' + chartWidth + ' ' + (chartHeight + 24)}
            width="100%"
            height={chartHeight + 24}
            role="img"
            aria-label="结构走势折线图"
          >
            <polyline
              points={poly}
              fill="none"
              stroke="var(--jade)"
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
              <th className="num">奇</th>
              <th className="num">偶</th>
              <th className="num">大</th>
              <th className="num">小</th>
              <th className="num">质</th>
              <th className="num">合</th>
              <th className="num">0 路</th>
              <th className="num">1 路</th>
              <th className="num">2 路</th>
            </tr>
          </thead>
          <tbody>
            {data.points.map((p) => (
              <tr key={p.issue}>
                <td><code>{p.issue}</code></td>
                <td>{p.draw_date}</td>
                <td className="num">{p.oddCount}</td>
                <td className="num">{p.evenCount}</td>
                <td className="num">{p.bigCount}</td>
                <td className="num">{p.smallCount}</td>
                <td className="num">{p.primeCount}</td>
                <td className="num">{p.compositeCount}</td>
                <td className="num">{p.mod0}</td>
                <td className="num">{p.mod1}</td>
                <td className="num">{p.mod2}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
