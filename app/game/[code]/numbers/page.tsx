import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import { mainNumberFrequency } from '../../../lib/db';
import NumberChart from '../NumberChart';

export default async function NumbersPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  const freq = await mainNumberFrequency(code, meta.mainMax);

  const totalDraws = freq.reduce((s, r) => s + r.count, 0) / meta.mainCount;
  const avgPerNumber = totalDraws > 0 ? totalDraws / meta.mainMax : 0;

  return (
    <>
      <h2>
        <a href={`/game/${code}`}>{meta.name}</a>
        {' / 主号码冷热分布'}
      </h2>
      <p className="muted">
        主号码范围 1–{meta.mainMax}。柱高 = 该号码在历史中作为主号开出的总次数。
        平均每个号码开出 <strong>{avgPerNumber.toFixed(0)}</strong> 次（共 {Math.round(totalDraws).toLocaleString('en-US')} 期）。
      </p>
      {freq.every((r) => r.count === 0) ? (
        <div className="empty">暂无数据</div>
      ) : (
        <NumberChart data={freq} />
      )}

      <h2 style={{ marginTop: 32 }}>近 50 期号码</h2>
      <p className="muted">红球为主号，蓝球为特别号（如有）。</p>
    </>
  );
}
