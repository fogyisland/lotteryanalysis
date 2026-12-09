'use client';

import { useMemo, useState } from 'react';
import type { FrequencyData } from '../../../../lib/analysis';
import { SummaryChip, TabEmpty } from './_shared';

/**
 * 基础频次 tab。
 *
 * 三块内容：
 *   1. 最近两期号码 + 重号（号码重复）提示；
 *   2. 号码热力网格 —— 按选定窗口渲染 1..mainMax，色阶随次数深浅；
 *   3. 明细表 —— 每个号码在 10/30/50/100/全部 窗口下的开出次数。
 *
 * 窗口切换只改统计口径，不重新取数（数据由服务端 getAnalysisData 一次性算好）。
 */

type WindowKey = 'w10' | 'w30' | 'w50' | 'w100' | 'total';

const WINDOW_OPTIONS: Array<{ key: WindowKey; label: string }> = [
  { key: 'w10', label: '近 10 期' },
  { key: 'w30', label: '近 30 期' },
  { key: 'w50', label: '近 50 期' },
  { key: 'w100', label: '近 100 期' },
  { key: 'total', label: '全部' },
];

export default function FrequencyTab({ data }: { data: FrequencyData }) {
  const [windowKey, setWindowKey] = useState<WindowKey>('w30');

  const stats = useMemo(() => {
    const values = data.numbers.map((row) => row.windows[windowKey]);
    const max = values.reduce((m, v) => Math.max(m, v), 0);
    const min = values.reduce((m, v) => Math.min(m, v), 0);
    const sum = values.reduce((s, v) => s + v, 0);
    const avg = values.length > 0 ? sum / values.length : 0;
    return { max, min, avg, sum };
  }, [data.numbers, windowKey]);

  // 与均值的偏离决定冷热分组，供明细表着色。
  const hotThreshold = stats.avg * 1.15;
  const coldThreshold = stats.avg * 0.85;

  const lastBalls = data.lastDraw.main;
  const prevBalls = data.prevDraw.main;

  return (
    <div className="tab-card">
      <h3>基础频次</h3>
      <p className="tab-sub">
        统计每个主号码在选定窗口内作为主号开出的次数。窗口越短越灵敏，越长越稳定。
      </p>

      <div className="summary-row">
        <SummaryChip label="最近一期" value={data.lastDraw.issue || '—'} />
        <SummaryChip label="开奖日期" value={data.lastDraw.draw_date || '—'} />
        <SummaryChip label="本期号码" value={lastBalls.length > 0 ? lastBalls.join(' ') : '—'} />
        <SummaryChip label="重号" value={data.repeats.length > 0 ? data.repeats.join(' ') : '无'} />
      </div>

      <h4>最近两期对照</h4>
      {prevBalls.length === 0 && lastBalls.length === 0 ? (
        <TabEmpty>暂无开奖数据</TabEmpty>
      ) : (
        <table className="data-table draws-compact">
          <thead>
            <tr>
              <th>期号</th>
              <th>开奖日期</th>
              <th>主号码</th>
              <th className="num">与上期重合</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>{data.lastDraw.issue || '—'}</code></td>
              <td>{data.lastDraw.draw_date || '—'}</td>
              <td>
                {lastBalls.length > 0
                  ? lastBalls.map((n) => <span className="ball ball-sm" key={n}>{n}</span>)
                  : '—'}
              </td>
              <td className="num">{data.repeats.length}</td>
            </tr>
            <tr>
              <td><code>{data.prevDraw.issue || '—'}</code></td>
              <td>{data.prevDraw.draw_date || '—'}</td>
              <td>
                {prevBalls.length > 0
                  ? prevBalls.map((n) => <span className="ball ball-sm" key={n}>{n}</span>)
                  : '—'}
              </td>
              <td className="num">—</td>
            </tr>
          </tbody>
        </table>
      )}

      <h4 style={{ marginTop: 24 }}>号码热力</h4>
      <div className="analysis-tabs" role="tablist" aria-label="频次窗口" style={{ margin: '8px 0 12px' }}>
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

      <p className="muted">
        共 {data.numbers.length} 个号码。窗口内合计开出 {stats.sum} 次，平均每个号码{' '}
        {stats.avg.toFixed(2)} 次；最高 {stats.max} 次，最低 {stats.min} 次。
      </p>

      {data.numbers.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <div className="heat-grid">
          {data.numbers.map((row) => {
            const value = row.windows[windowKey];
            const ratio = stats.max > 0 ? value / stats.max : 0;
            const alpha = 0.12 + ratio * 0.78;
            return (
              <div
                className="heat-cell"
                key={row.number}
                title={`号码 ${row.number} · ${windowKey} 开出 ${value} 次`}
                style={{ background: `rgba(193, 39, 45, ${alpha.toFixed(3)})` }}
              >
                <span className="heat-n" style={{ color: ratio > 0.55 ? '#fff' : 'var(--fg)' }}>
                  {row.number}
                </span>
                <span className="heat-v" style={{ color: ratio > 0.55 ? 'rgba(255,255,255,0.85)' : 'var(--muted)' }}>
                  {value}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <h4 style={{ marginTop: 24 }}>各窗口明细</h4>
      {data.numbers.length === 0 ? (
        <TabEmpty>暂无数据</TabEmpty>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>号码</th>
              <th className="num">近 10 期</th>
              <th className="num">近 30 期</th>
              <th className="num">近 50 期</th>
              <th className="num">近 100 期</th>
              <th className="num">全部</th>
              <th>冷热</th>
            </tr>
          </thead>
          <tbody>
            {data.numbers.map((row) => {
              const value = row.windows[windowKey];
              const tag = value >= hotThreshold ? '热' : value <= coldThreshold ? '冷' : '温';
              const cls = value >= hotThreshold ? 'hot' : value <= coldThreshold ? 'cold' : '';
              return (
                <tr key={row.number}>
                  <td><code>{row.number}</code></td>
                  <td className={`num ${cls}`}>{row.windows.w10}</td>
                  <td className={`num ${cls}`}>{row.windows.w30}</td>
                  <td className={`num ${cls}`}>{row.windows.w50}</td>
                  <td className={`num ${cls}`}>{row.windows.w100}</td>
                  <td className="num">{row.windows.total}</td>
                  <td>
                    <span className={`heat-tag ${cls || 'warm'}`}>{tag}</span>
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
