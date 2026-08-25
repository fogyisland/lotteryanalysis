'use client';

import type { PredictResult } from './action-types';

export default function PredictOutput({ result }: { result: PredictResult }) {
  const maxScore = Math.max(...result.perNumberScores.map((s) => s.score));

  const copyText = () => {
    const disclaimer = '本算法基于统计学模型与玄学模型生成，仅供娱乐交流使用，不构成任何中奖保证。\n\n';
    const combos = result.topCombinations
      .map((c, i) => `${i + 1}. [${c.combo.join(', ')}] (score: ${c.finalScore.toFixed(3)})`)
      .join('\n');
    navigator.clipboard.writeText(disclaimer + combos);
  };

  return (
    <div>
      <div className="muted">
        Models: bayes={result.providerVersions.bayes} markov={result.providerVersions.markov} dl={result.providerVersions.dl}
        <br />
        Weights used: {result.weightsUsed.bayes.toFixed(3)} / {result.weightsUsed.markov.toFixed(3)} / {result.weightsUsed.dl.toFixed(3)} ({result.weightMode})
      </div>

      <h3>Top {result.topCombinations.length} combinations</h3>
      <table className="predict-output-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Combo</th>
            <th>Score</th>
            <th>Penalty</th>
          </tr>
        </thead>
        <tbody>
          {result.topCombinations.map((c, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{c.combo.join(', ')}</td>
              <td>{c.finalScore.toFixed(3)}</td>
              <td>{c.penalties.reduce((a, p) => a + p.weighted, 0).toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {result.providerVersions.dl === 'fallback' && (
        <div className="predict-fallback-notice">
          ⚠ LSTM 模型未加载，DL 推荐使用启发式替补。
        </div>
      )}

      <h3>Per-number heatmap</h3>
      <div
        className="predict-heatmap"
        style={{ gridTemplateColumns: `repeat(${Math.min(10, result.perNumberScores.length)}, 36px)` }}
      >
        {result.perNumberScores.map((s) => {
          const intensity = s.score / maxScore;
          const bg = `rgba(25, 118, 210, ${intensity})`;
          return (
            <div
              key={s.num}
              className="predict-heatmap-cell"
              style={{ background: bg, color: intensity > 0.5 ? 'white' : 'black' }}
            >
              {String(s.num).padStart(2, '0')}
            </div>
          );
        })}
      </div>

      <button onClick={copyText}>Copy as text</button>

      <p className="muted" style={{ marginTop: '1rem', fontSize: '0.85rem' }}>
        for entertainment only · dl={result.providerVersions.dl} · {new Date(result.computedAt).toLocaleString('zh-CN')}
      </p>
    </div>
  );
}