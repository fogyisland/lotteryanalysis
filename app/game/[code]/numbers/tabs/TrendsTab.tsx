'use client';

import { useMemo } from 'react';
import type { TrendsData } from '../../../../lib/analysis';
import { SummaryChip, TabEmpty, toPolyline } from './_shared';

/**
 * 动态趋势 tab。
 *
 *   - 冷转热：找出历史上经历最长"连续未出"的号码，并统计这段遗漏结束后
 *     紧随其后 5 期内的再现情况（appearedNext 存的是相对最新一期的倒数期数）。
 *   - 标准差曲线：以 30 期为滑动窗口，统计各号码开出频率的标准差，
 *     数值越高表示分布越不均匀（冷热分化越明显）。
 */

export default function TrendsTab({ data }: { data: TrendsData }) {
  const colds = data.recentColds;
  const history = data.stdDevHistory;

  // stdDevHistory 同样是 DESC（新→旧），绘图反转成时间正序。
  const stdValues = useMemo(() => [...history].reverse().map((p) => p.stdDev), [history]);
  const stdMax = stdValues.reduce((m, v) => Math.max(m, v), 0);
  const stdMin = stdValues.reduce((m, v) => Math.min(m, v), 0);
  const stdAvg = stdValues.length > 0 ? stdValues.reduce((s, v) => s + v, 0) / stdValues.length : 0;

  const chartWidth = 720;
  const chartHeight = 160;
  const poly = toPolyline(stdValues, chartWidth, chartHeight, stdMin, stdMax);

  const oldestDate = history.length > 0 ? history[history.length - 1]!.drawDate : '';
  const newestDate = history.length > 0 ? history[0]!.drawDate : '';

  // appearedNext 里存的是"距离最新一期的倒数期数"（0 = 最新一期），
  // 展示时转成更直观的"第 N 期后再现"。
  function formatReappear(offsets: number[]): string {
    if (offsets.length === 0) return '未再现';
    return offsets
      .slice()
      .sort((a, b) => a - b)
      .map((o) => '第 ' + (o + 1) + ' 期')
      .join('、');
  }

  return (
    <div className="tab-card">
      <h3>动态趋势</h3>
      <p className="tab-sub">
        追踪"冷号转热"的回补节奏，以及号码频率分布的均匀程度（标准差越低越均匀）。
      </p>

      <div className="summary-row">
        <SummaryChip label="候选冷号" value={colds.length} />
        <SummaryChip label="曲线点数" value={history.length} />
        <SummaryChip label="标准差均值" value={history.length > 0 ? stdAvg.toFixed(4) : '—'} />
        <SummaryChip
          label="标准差范围"
          value={history.length > 0 ? stdMin.toFixed(4) + ' - ' + stdMax.toFixed(4) : '—'}
        />
      </div>

      <h4>冷转热候选</h4>
      <p className="muted">
        下列号码曾经历过明显的连续未出阶段（至少 3 期），表中给出该阶段长度及其结束后的
        5 期内再现位置。
      </p>
      {colds.length === 0 ? (
        <TabEmpty>暂无符合条件的冷号（历史期数不足或号码分布过于均匀）</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>号码</th>
              <th className="num">最长连续未出</th>
              <th className="num">遗漏后再现次数</th>
              <th>再现位置</th>
            </tr>
          </thead>
          <tbody>
            {colds.map((row) => (
              <tr key={row.number}>
                <td><code>{row.number}</code></td>
                <td className="num overdue">{row.missedFor}</td>
                <td className="num">{row.appearedNext.length}</td>
                <td className="muted">{formatReappear(row.appearedNext)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h4 style={{ marginTop: 24 }}>频率标准差曲线</h4>
      <p className="muted">
        每个点代表该期起算的 30 期窗口内，各号码开出频率的标准差。曲线上行 = 冷热分化加剧，
        下行 = 分布趋于均匀。
      </p>
      {history.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <div className="chart-frame">
          <p className="chart-title">
            {'左为最旧，右为最新；取值范围 ' + stdMin.toFixed(4) + ' - ' + stdMax.toFixed(4)}
          </p>
          <svg
            viewBox={'0 0 ' + chartWidth + ' ' + (chartHeight + 24)}
            width="100%"
            height={chartHeight + 24}
            role="img"
            aria-label="频率标准差走势图"
          >
            <polyline
              points={poly}
              fill="none"
              stroke="var(--emerald)"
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

      <h4 style={{ marginTop: 24 }}>标准差明细</h4>
      {history.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>窗口起始日</th>
              <th className="num">标准差</th>
              <th>相对均值</th>
            </tr>
          </thead>
          <tbody>
            {history.map((p, i) => {
              const diff = p.stdDev - stdAvg;
              return (
                <tr key={p.drawDate + '-' + i}>
                  <td>{p.drawDate}</td>
                  <td className="num">{p.stdDev.toFixed(4)}</td>
                  <td className="muted">
                    {Math.abs(diff) < 1e-9 ? '持平' : diff > 0 ? '偏高 ' + diff.toFixed(4) : '偏低 ' + (-diff).toFixed(4)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
