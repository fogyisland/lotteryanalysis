'use client';

import { useState } from 'react';
import type { PredictResult } from './action-types';

export default function PredictOutput({ result }: { result: PredictResult }) {
  const [copied, setCopied] = useState(false);

  // 单号评分：用 min/max 归一化，保证分数普遍偏低时仍有可见的强弱对比。
  const numberScores = result.perNumberScores.map((s) => s.score);
  const minNumberScore = Math.min(...numberScores);
  const maxNumberScore = Math.max(...numberScores);
  const numberSpan = maxNumberScore - minNumberScore;

  // 组合分数通常为负（对数值求和），不能直接用「分数 / 最大值」。
  // 这里按分数区间线性映射：排名第一的组合满格，最后一名保留最小可见宽度。
  const comboScore = result.topCombinations.map((c) => c.finalScore);
  const minComboScore = Math.min(...comboScore);
  const maxComboScore = Math.max(...comboScore);
  const comboSpan = maxComboScore - minComboScore;

  const copyText = async () => {
    const disclaimer = '本页面为历史数据统计实验，不代表未来开奖结果，请理性参与。\n\n';
    const combos = result.topCombinations
      .map((c, i) => `${i + 1}. ${c.combo.map((n) => String(n).padStart(2, '0')).join(' ')}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(disclaimer + combos);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="predict-result">
      <div className="predict-meta">
        <span>算法版本：贝叶斯 {result.providerVersions.bayes} · 马尔可夫 {result.providerVersions.markov} · 深度学习 {result.providerVersions.dl}</span>
        <span>实际权重：{result.weightsUsed.bayes.toFixed(2)} / {result.weightsUsed.markov.toFixed(2)} / {result.weightsUsed.dl.toFixed(2)}</span>
      </div>

      <div className="section-heading">
        <div><h2>排序靠前的组合</h2><p>根据当前配置的统计分数排序，不是中奖概率。</p></div>
        <button type="button" className="btn" onClick={copyText}>
          {copied ? '✓ 已复制' : '复制组合'}
        </button>
      </div>

      <div className="combo-list">
        {result.topCombinations.map((c, i) => {
          const ratio = comboSpan > 1e-9 ? (c.finalScore - minComboScore) / comboSpan : 1;
          const scorePct = Math.max(12, Math.round(ratio * 100));
          return (
            <div key={i} className="combo-card">
              <div className="combo-rank">{i + 1}</div>
              <div className="combo-numbers">
                {c.combo.map((n) => (
                  <span className="ball" key={n}>{String(n).padStart(2, '0')}</span>
                ))}
              </div>
              <div className="combo-score">
                <span className="combo-score-value">{c.finalScore.toFixed(3)}</span>
                <div className="combo-score-bar" aria-hidden="true">
                  <div className="combo-score-fill" style={{ width: `${scorePct}%` }} />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {result.providerVersions.dl === 'fallback' && (
        <div className="predict-fallback-notice">
          ⚠ LSTM 模型未加载，DL 推荐使用启发式替补。
        </div>
      )}

      <div className="section-heading">
        <div><h2>单号评分分布</h2><p>颜色深浅表示模型评分相对强弱。</p></div>
      </div>
      <div
        className="predict-heatmap"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(42px, 1fr))` }}
        role="list"
        aria-label="单号评分"
      >
        {result.perNumberScores.map((s) => {
          const intensity = numberSpan > 1e-9 ? (s.score - minNumberScore) / numberSpan : 0.5;
          const bg = `color-mix(in srgb, var(--jade) ${Math.round(10 + intensity * 62)}%, var(--surface-raised))`;
          return (
            <div
              key={s.num}
              className="predict-heatmap-cell"
              style={{ background: bg }}
              role="listitem"
              aria-label={`号码 ${s.num}，评分 ${s.score.toFixed(3)}`}
              title={`号码 ${s.num} · 评分 ${s.score.toFixed(3)}`}
            >
              <span className="heat-num">{String(s.num).padStart(2, '0')}</span>
              <span className="heat-score">{s.score.toFixed(2)}</span>
            </div>
          );
        })}
      </div>

      <p className="muted" style={{ marginTop: '1rem' }}>
        计算时间：{new Date(result.computedAt).toLocaleString('zh-CN')} · 统计实验仅供参考
      </p>
    </div>
  );
}
