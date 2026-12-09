'use client';

import { useMemo, useState } from 'react';
import type { FrequencyData, FrequencyNumberRow } from '../../../../lib/analysis';
import { SummaryChip, TabEmpty } from './_shared';

/**
 * 基础频次 tab。
 *
 * 三块内容：
 *   1. 最近两期号码 + 重号（号码重复）提示；
 *   2. 号码热力网格 —— 按选定窗口渲染 1..mainMax，色阶随次数深浅；
 *   3. 明细表 —— 每个号码在 10/30/50/100/全部 窗口下的开出次数。
 *
 * 有特别号（双色球蓝球 / 大乐透后区）的彩种，额外渲染一组玉青色的
 * 特别号热力与明细，避免蓝球被主号池平均掉。
 *
 * 窗口切换只改统计口径，不重新取数（数据由服务端 getAnalysisData 一次性算好）。
 */

type WindowKey = 'w10' | 'w30' | 'w50' | 'w100' | 'total';

type Tone = 'main' | 'special';

const WINDOW_OPTIONS: Array<{ key: WindowKey; label: string }> = [
  { key: 'w10', label: '近 10 期' },
  { key: 'w30', label: '近 30 期' },
  { key: 'w50', label: '近 50 期' },
  { key: 'w100', label: '近 100 期' },
  { key: 'total', label: '全部' },
];

const TONE_COLOR: Record<Tone, string> = {
  main: 'var(--crimson)',
  special: 'var(--jade)',
};

function windowStats(rows: FrequencyNumberRow[], windowKey: WindowKey) {
  const values = rows.map((row) => row.windows[windowKey]);
  const max = values.reduce((m, v) => Math.max(m, v), 0);
  const min = values.reduce((m, v) => Math.min(m, v), 0);
  const sum = values.reduce((s, v) => s + v, 0);
  const avg = values.length > 0 ? sum / values.length : 0;
  return { max, min, avg, sum };
}

function HeatGrid({ rows, windowKey, tone }: { rows: FrequencyNumberRow[]; windowKey: WindowKey; tone: Tone }) {
  if (rows.length === 0) return <TabEmpty>暂无数据</TabEmpty>;
  const stats = windowStats(rows, windowKey);
  return (
    <div className="heat-grid">
      {rows.map((row) => {
        const value = row.windows[windowKey];
        const ratio = stats.max > 0 ? value / stats.max : 0;
        const strength = 12 + ratio * 78;
        return (
          <div
            className="heat-cell"
            key={row.number}
            title={`号码 ${row.number} · ${windowKey} 开出 ${value} 次`}
            style={{ background: `color-mix(in srgb, ${TONE_COLOR[tone]} ${strength.toFixed(0)}%, transparent)` }}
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
  );
}

function WindowTable({ rows, windowKey, tone }: { rows: FrequencyNumberRow[]; windowKey: WindowKey; tone: Tone }) {
  if (rows.length === 0) return <TabEmpty>暂无数据</TabEmpty>;
  const stats = windowStats(rows, windowKey);
  const hotThreshold = stats.avg * 1.15;
  const coldThreshold = stats.avg * 0.85;
  return (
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
        {rows.map((row) => {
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
  );
}

export default function FrequencyTab({ data }: { data: FrequencyData }) {
  const [windowKey, setWindowKey] = useState<WindowKey>('w30');

  const stats = useMemo(() => windowStats(data.numbers, windowKey), [data.numbers, windowKey]);

  const lastBalls = data.lastDraw.main;
  const prevBalls = data.prevDraw.main;
  const lastSpecial = data.lastDraw.special;
  const prevSpecial = data.prevDraw.special;
  const hasSpecial = data.specialNumbers !== null;
  const specialName = data.specialLabel ?? '特别号码';

  return (
    <div className="tab-card">
      <h3>基础频次</h3>
      <p className="tab-sub">
        统计每个号码在选定窗口内开出的次数。窗口越短越灵敏，越长越稳定。
        {hasSpecial ? `特别号码（${specialName}）单独统计，不与主号混算。` : ''}
      </p>

      <div className="summary-row">
        <SummaryChip label="最近一期" value={data.lastDraw.issue || '—'} />
        <SummaryChip label="开奖日期" value={data.lastDraw.draw_date || '—'} />
        <SummaryChip label="本期号码" value={lastBalls.length > 0 ? lastBalls.join(' ') : '—'} />
        {hasSpecial && (
          <SummaryChip
            label={`本期${specialName}`}
            value={lastSpecial.length > 0
              ? lastSpecial.map((n) => <span className="ball ball-sm special" key={n}>{n}</span>)
              : '—'}
          />
        )}
        <SummaryChip label="重号" value={data.repeats.length > 0 ? data.repeats.join(' ') : '无'} />
        {hasSpecial && (
          <SummaryChip
            label={`${specialName}重号`}
            value={data.specialRepeats.length > 0 ? data.specialRepeats.join(' ') : '无'}
          />
        )}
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
              {hasSpecial && <th>{specialName}</th>}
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
              {hasSpecial && (
                <td>
                  {lastSpecial.length > 0
                    ? lastSpecial.map((n) => <span className="ball ball-sm special" key={n}>{n}</span>)
                    : '—'}
                </td>
              )}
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
              {hasSpecial && (
                <td>
                  {prevSpecial.length > 0
                    ? prevSpecial.map((n) => <span className="ball ball-sm special" key={n}>{n}</span>)
                    : '—'}
                </td>
              )}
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
        共 {data.numbers.length} 个主号码。窗口内合计开出 {stats.sum} 次，平均每个号码{' '}
        {stats.avg.toFixed(2)} 次；最高 {stats.max} 次，最低 {stats.min} 次。
      </p>

      <HeatGrid rows={data.numbers} windowKey={windowKey} tone="main" />

      <h4 style={{ marginTop: 24 }}>各窗口明细</h4>
      <WindowTable rows={data.numbers} windowKey={windowKey} tone="main" />

      {hasSpecial && data.specialNumbers && (
        <>
          <h4 style={{ marginTop: 32 }}>{specialName}热力（独立统计）</h4>
          <p className="muted">
            共 {data.specialNumbers.length} 个{specialName}号码。玉青色深浅代表窗口内开出次数，
            与主号码分开计数，{specialName}冷热不再被主号稀释。
          </p>
          <HeatGrid rows={data.specialNumbers} windowKey={windowKey} tone="special" />

          <h4 style={{ marginTop: 24 }}>{specialName}各窗口明细</h4>
          <WindowTable rows={data.specialNumbers} windowKey={windowKey} tone="special" />
        </>
      )}
    </div>
  );
}
