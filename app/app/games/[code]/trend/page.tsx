import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import { yearlyStats } from '@/app/lib/db';
import TrendChart from '@/app/game/[code]/TrendChart';

function fmtYi(value: number | null): string {
  if (value === null) return '—';
  return `${(value / 1e8).toFixed(2)} 亿`;
}

export default async function TrendPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  const rows = (await yearlyStats(code)).map((r) => ({
    year: r.year,
    total_sales_yuan: r.total_sales !== null ? r.total_sales / 100 : null,
    avg_pool_yuan: r.avg_pool !== null ? r.avg_pool / 100 : null,
  }));

  const latest = rows.length > 0 ? rows[rows.length - 1] : undefined;
  const peak = rows.reduce<(typeof rows)[number] | undefined>((best, row) => {
    if (row.total_sales_yuan === null) return best;
    if (!best || row.total_sales_yuan > (best.total_sales_yuan ?? 0)) return row;
    return best;
  }, undefined);

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/app/games/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span><span>年度趋势</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">年度数据 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">销量与奖池走势</h1>
          <p className="page-lede">按开奖年份汇总销售额与平均奖池。销量为年度总和，奖池为年度平均值，均换算为亿元。</p>
        </div>
      </header>
      {rows.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">暂无年度数据</strong>
          <span className="empty-text">需要先完成开奖采集，至少包含一个完整年份后才能汇总趋势。</span>
        </div>
      ) : (
        <>
          <div className="summary-row" aria-label="年度趋势摘要">
            <div className="summary-chip">
              <span className="chip-label">覆盖年份</span>
              <span className="chip-value">{rows[0]?.year ?? '—'}–{latest?.year ?? '—'}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">{latest?.year ?? '最新'} 年销量</span>
              <span className="chip-value">{fmtYi(latest?.total_sales_yuan ?? null)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">峰值年份</span>
              <span className="chip-value">{peak ? `${peak.year} · ${fmtYi(peak.total_sales_yuan)}` : '—'}</span>
            </div>
          </div>

          <div className="chart-frame">
            <div className="chart-head">
              <div>
                <h3 className="chart-title">年度销售额与平均奖池</h3>
                <p className="chart-sub">左轴为年度总销量，右轴为年平均奖池，虚线表示奖池。</p>
              </div>
              <div className="chart-legend" aria-hidden="true">
                <span className="chart-legend-item"><i className="chart-legend-swatch sales" />年销量</span>
                <span className="chart-legend-item"><i className="chart-legend-swatch pool" />平均奖池</span>
              </div>
            </div>
            <TrendChart data={rows} />
          </div>
        </>
      )}
    </>
  );
}
