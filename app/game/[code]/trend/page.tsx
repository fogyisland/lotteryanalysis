import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import { yearlyStats } from '../../../lib/db';
import TrendChart from '../TrendChart';

export default async function TrendPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  const rows = (await yearlyStats(code)).map((r) => ({
    year: r.year,
    total_sales_yuan: r.total_sales !== null ? r.total_sales / 100 : null,
    avg_pool_yuan: r.avg_pool !== null ? r.avg_pool / 100 : null,
  }));

  return (
    <>
      <h2>
        <a href={`/game/${code}`}>{meta.name}</a>
        {' / 销量与奖池走势'}
      </h2>
      <p className="muted">按年聚合。年销量 = 当年所有期销量之和；平均奖池 = 当年所有期奖池余额的平均值。</p>
      {rows.length === 0 ? (
        <div className="empty">暂无数据</div>
      ) : (
        <TrendChart data={rows} />
      )}
    </>
  );
}
