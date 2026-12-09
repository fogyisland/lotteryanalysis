'use client';

import { useMemo, useState } from 'react';
import type { OmissionData } from '../../../../lib/analysis';
import { SummaryChip, TabEmpty } from './_shared';

/**
 * 遗漏与周期 tab。
 *
 * 遗漏 = 该号码连续未开出的期数。
 *   - currentOmission：当前已遗漏多少期（0 = 最近一期刚开出）
 *   - maxOmission：历史最大遗漏
 *   - avgOmission：平均遗漏 = 总期数 / 开出次数
 *   - expectationIndex：期望指数 = currentOmission / avgOmission。
 *     > 1 表示"该出而未出"，是传统遗漏分析里常用的追号参考。
 *
 * 排序支持 4 种口径，默认按期望指数降序（最"该出"的在最上面）。
 */

type SortKey = 'expectationIndex' | 'currentOmission' | 'maxOmission' | 'number';

const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: 'expectationIndex', label: '期望指数' },
  { key: 'currentOmission', label: '当前遗漏' },
  { key: 'maxOmission', label: '最大遗漏' },
  { key: 'number', label: '号码' },
];

export default function OmissionTab({ data }: { data: OmissionData }) {
  const [sortKey, setSortKey] = useState<SortKey>('expectationIndex');

  const rows = useMemo(() => {
    const copied = [...data.numbers];
    copied.sort((a, b) => {
      if (sortKey === 'number') return a.number - b.number;
      return b[sortKey] - a[sortKey] || a.number - b.number;
    });
    return copied;
  }, [data.numbers, sortKey]);

  const summary = useMemo(() => {
    if (data.numbers.length === 0) {
      return { overdue: 0, maxCurrent: 0, avgCurrent: 0, hot: 0 };
    }
    const overdue = data.numbers.filter((n) => n.expectationIndex > 1).length;
    const hot = data.numbers.filter((n) => n.currentOmission === 0).length;
    const maxCurrent = data.numbers.reduce((m, n) => Math.max(m, n.currentOmission), 0);
    const avgCurrent =
      data.numbers.reduce((s, n) => s + n.currentOmission, 0) / data.numbers.length;
    return { overdue, maxCurrent, avgCurrent, hot };
  }, [data.numbers]);

  return (
    <div className="tab-card">
      <h3>遗漏与周期</h3>
      <p className="tab-sub">
        遗漏 = 连续未开出的期数。期望指数 = 当前遗漏 ÷ 平均遗漏，大于 1 即为"超期未出"。
      </p>

      <div className="summary-row">
        <SummaryChip label="统计期数" value={data.totalDraws} />
        <SummaryChip label="超期号码" value={summary.overdue} />
        <SummaryChip label="最近一期开出" value={summary.hot} />
        <SummaryChip label="最大当前遗漏" value={summary.maxCurrent} />
        <SummaryChip label="平均当前遗漏" value={summary.avgCurrent.toFixed(1)} />
      </div>

      <h4>遗漏排行</h4>
      <div className="analysis-tabs" role="tablist" aria-label="遗漏排序" style={{ margin: '8px 0 12px' }}>
        {SORT_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            role="tab"
            aria-selected={sortKey === opt.key}
            className={sortKey === opt.key ? 'active' : ''}
            onClick={() => setSortKey(opt.key)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {data.numbers.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>号码</th>
              <th className="num">当前遗漏</th>
              <th className="num">最大遗漏</th>
              <th className="num">平均遗漏</th>
              <th className="num">期望指数</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const isOverdue = row.expectationIndex > 1;
              const isJustHit = row.currentOmission === 0;
              return (
                <tr key={row.number}>
                  <td><code>{row.number}</code></td>
                  <td className={`num ${isOverdue ? 'overdue' : ''}`}>{row.currentOmission}</td>
                  <td className="num">{row.maxOmission}</td>
                  <td className="num">{row.avgOmission.toFixed(1)}</td>
                  <td className={`num ${isOverdue ? 'overdue' : ''}`}>{row.expectationIndex.toFixed(2)}</td>
                  <td className="muted">
                    {isJustHit ? '刚开出' : isOverdue ? '超期' : '正常'}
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
