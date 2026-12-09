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
      <nav aria-label="面包屑" className="breadcrumb">
        <a href="/game">数据中心</a><span aria-hidden="true">/</span>
        <a href={`/game/${code}`}>{meta.name}</a><span aria-hidden="true">/</span><span>年度趋势</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">年度数据 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">销量与奖池走势</h1>
          <p className="page-lede">按开奖年份汇总销售额与平均奖池。销量为年度总和，奖池为年度平均值。</p>
        </div>
      </header>
      {rows.length === 0 ? (
        <div className="empty">暂无数据</div>
      ) : (
        <div className="chart-frame">
          <p className="chart-title">年度销售额与平均奖池</p>
          <TrendChart data={rows} />
        </div>
      )}
    </>
  );
}
