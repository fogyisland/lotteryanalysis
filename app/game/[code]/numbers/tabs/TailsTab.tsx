'use client';

import { useMemo, useState } from 'react';
import type { TailsData } from '../../../../lib/analysis';
import { BarList, SummaryChip, TabEmpty } from './_shared';

/**
 * 尾数维度 tab。
 *
 * 尾数 = 号码 % 10（0-9）。对 pl3 / pl5 这类逐位数字的彩种，尾数即数字本身；
 * 对 ssq / dlt 这类多位数彩种，尾数是"末位分布"的二次视角。
 *
 * 每个尾给出 30/100/全部 三个窗口的开出次数，以及当前遗漏期数。
 */

type TailWindowKey = 'count30' | 'count100' | 'totalCount';

const WINDOW_OPTIONS: Array<{ key: TailWindowKey; label: string }> = [
  { key: 'count30', label: '近 30 期' },
  { key: 'count100', label: '近 100 期' },
  { key: 'totalCount', label: '全部' },
];

export default function TailsTab({ data }: { data: TailsData }) {
  const [windowKey, setWindowKey] = useState<TailWindowKey>('count30');

  const stats = useMemo(() => {
    const values = data.tails.map((t) => t[windowKey]);
    const max = values.reduce((m, v) => Math.max(m, v), 0);
    const min = values.reduce((m, v) => Math.min(m, v), 0);
    const sum = values.reduce((s, v) => s + v, 0);
    const avg = values.length > 0 ? sum / values.length : 0;
    return { max, min, sum, avg };
  }, [data.tails, windowKey]);

  const hottest = useMemo(() => {
    if (data.tails.length === 0) return null;
    return data.tails.reduce((best, t) => (t[windowKey] > best[windowKey] ? t : best), data.tails[0]!);
  }, [data.tails, windowKey]);

  const mostOmitted = useMemo(() => {
    if (data.tails.length === 0) return null;
    return data.tails.reduce(
      (best, t) => (t.currentOmission > best.currentOmission ? t : best),
      data.tails[0]!,
    );
  }, [data.tails]);

  const barRows = useMemo(() => {
    return [...data.tails]
      .sort((a, b) => b[windowKey] - a[windowKey])
      .map((t) => ({
        name: '尾 ' + t.tail,
        value: t[windowKey],
        display: String(t[windowKey]),
      }));
  }, [data.tails, windowKey]);

  return (
    <div className="tab-card">
      <h3>尾数维度</h3>
      <p className="tab-sub">
        尾数 = 号码对 10 取余。观察 0–9 十个尾在不同窗口下的冷热，以及各自的当前遗漏。
      </p>

      <div className="summary-row">
        <SummaryChip label="窗口合计" value={stats.sum} />
        <SummaryChip label="单尾均值" value={stats.avg.toFixed(2)} />
        <SummaryChip label="最高" value={hottest ? '尾 ' + hottest.tail + '（' + hottest[windowKey] + '）' : '—'} />
        <SummaryChip
          label="最大当前遗漏"
          value={mostOmitted ? '尾 ' + mostOmitted.tail + '（' + mostOmitted.currentOmission + ' 期）' : '—'}
        />
      </div>

      <h4>冷热排行</h4>
      <div className="analysis-tabs" role="tablist" aria-label="尾数窗口" style={{ margin: '8px 0 12px' }}>
        {WINDOW_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            role="tab"
            aria-selected={windowKey === opt.key}
            className={windowKey === opt.key ? 'active' : ''}
            onClick={() => setWindowKey(opt.key)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {data.tails.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <BarList rows={barRows} max={stats.max} />
      )}

      <h4 style={{ marginTop: 24 }}>尾数明细</h4>
      {data.tails.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>尾数</th>
              <th className="num">近 30 期</th>
              <th className="num">近 100 期</th>
              <th className="num">全部</th>
              <th className="num">当前遗漏</th>
              <th>冷热</th>
            </tr>
          </thead>
          <tbody>
            {data.tails.map((t) => {
              const value = t[windowKey];
              const tag = value >= stats.avg * 1.15 ? '热' : value <= stats.avg * 0.85 ? '冷' : '温';
              const cls = value >= stats.avg * 1.15 ? 'hot' : value <= stats.avg * 0.85 ? 'cold' : '';
              return (
                <tr key={t.tail}>
                  <td><code>{t.tail}</code></td>
                  <td className={`num ${cls}`}>{t.count30}</td>
                  <td className={`num ${cls}`}>{t.count100}</td>
                  <td className={`num ${cls}`}>{t.totalCount}</td>
                  <td className="num overdue">{t.currentOmission}</td>
                  <td className="muted">{tag}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
