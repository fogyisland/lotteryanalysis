'use client';

import { useEffect, useState } from 'react';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import type { GameCode } from '../../../../app/lib/games';

interface BaguaPicks {
  date: string;
  season: string;
  hour: string;
  picks: Array<{ num: number; score: number }>;
}

const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供娱乐交流使用，不构成任何中奖保证。';

export default function BaguaPanel({ gameCode }: { gameCode: string }) {
  const meta = GAME_META[gameCode as keyof typeof GAME_META];
  const applicable = meta?.baguaApplicable ?? false;

  const [picks, setPicks] = useState<BaguaPicks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!applicable) return;
    // 切换彩种 / 组件卸载后，旧的异步结果不能再写 state（否则会用上一个彩种的
    // 结果覆盖新的，或者在卸载后 setState）。
    let cancelled = false;
    setError(null);
    setPicks(null);
    // Lazy-load BaguaProvider and compute
    (async () => {
      const { BaguaProvider } = await import('../../../../src/lib/predict/providers/BaguaProvider');
      const provider = new BaguaProvider();
      // maxNum 是号码个数（洛书九宫固定 9 个宫位，这里按主区号码数传入）：
      // 3D/排列3/排列5/七星彩的主区是 0–9，共 10 个号码，不能直接用上界 9。
      const maxNum = meta ? meta.mainMax - meta.mainMin + 1 : 10;
      const scores = await provider.score({ gameCode: gameCode as GameCode, draws: [], maxNum });
      const top = provider.topPicks(scores, 3);
      if (cancelled) return;
      setPicks({
        date: new Date().toLocaleString('zh-CN'),
        season: '当前节气',
        hour: '当前时辰',
        picks: top,
      });
    })().catch((err: unknown) => {
      if (cancelled) return;
      console.error('[bagua] 起卦计算失败：', err);
      setError('八卦推荐计算失败，请稍后重试。');
    });
    return () => { cancelled = true; };
  }, [gameCode, applicable, meta, retryKey]);

  if (!applicable) {
    // 只有主区是 0–9 的数字型彩种才能把号码映射到洛书九宫，选号型玩法（双色球 1–33、
    // 大乐透 1–35 等）硬套会得到没有意义的推荐，所以这里明确说明原因，避免被当成故障。
    return (
      <div className="predict-disabled">
        <p>
          八卦推荐仅支持 0–9 的数字型彩种（3D、排列3、排列5、七星彩）。
          本彩种主区为 {meta?.mainMin ?? '?'}–{meta?.mainMax ?? '?'}，属于选号玩法，
          号码与九宫数字没有对应关系，因此该分支不参与本次预测。
        </p>
        <p className="muted">贝叶斯、马尔可夫、LSTM 等分支照常参与权重融合，不影响预测结果。</p>
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert">
        <p>{error}</p>
        <button type="button" className="btn" onClick={() => setRetryKey((key) => key + 1)}>
          重试
        </button>
      </div>
    );
  }

  if (!picks) return <div>计算中...</div>;

  return (
    <div>
      <p className="muted">
        起卦时刻: {picks.date}
        <br />
        ({picks.season} · {picks.hour})
      </p>
      <h3>Top picks (玄学推荐)</h3>
      <ol>
        {picks.picks.map((p) => (
          <li key={p.num}>
            {p.num} (能量分: {p.score.toFixed(2)})
          </li>
        ))}
      </ol>
      <p className="muted">仅供娱乐。{DISCLAIMER_TEXT}</p>
    </div>
  );
}