import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import Disclaimer from './Disclaimer';
import PredictClient from './PredictClient';

export default async function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <Disclaimer />
      <h2>
        <a href={`/game/${code}`}>{meta.name}</a>
        {' / 预测'}
      </h2>
      <p className="muted">基于 Ensemble Scoring（贝叶斯 + 马尔可夫 + LSTM）与玄学模型生成。仅供娱乐。</p>
      <PredictClient gameCode={code} />
    </>
  );
}
