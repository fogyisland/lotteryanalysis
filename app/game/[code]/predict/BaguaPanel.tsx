'use client';

import { useEffect, useState } from 'react';
import { GAME_META } from '../../../../src/lib/predict/game-meta';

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

  useEffect(() => {
    if (!applicable) return;
    // Lazy-load BaguaProvider and compute
    (async () => {
      const { BaguaProvider } = await import('../../../../src/lib/predict/providers/BaguaProvider');
      const provider = new BaguaProvider();
      const scores = await provider.score({ gameCode: gameCode as any, draws: [], maxNum: meta.mainMax });
      const top = provider.topPicks(scores, 3);
      setPicks({
        date: new Date().toLocaleString('zh-CN'),
        season: '当前节气',
        hour: '当前时辰',
        picks: top,
      });
    })();
  }, [gameCode, applicable, meta?.mainMax]);

  if (!applicable) {
    return (
      <div className="predict-disabled">
        <p>本彩种非数字游戏（主区 {meta?.mainMax ?? '?'}），Bagua 推荐不适用。</p>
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
        {picks.picks.map((p, i) => (
          <li key={i}>
            {p.num} (能量分: {p.score.toFixed(2)})
          </li>
        ))}
      </ol>
      <p className="muted">仅供娱乐。{DISCLAIMER_TEXT}</p>
    </div>
  );
}