import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import { gameSummary, recentDraws, type DrawRow } from '@/app/lib/db';
import Numbers from '@/app/game/[code]/Numbers';

function fmtYuan(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} 元`;
}

export default async function GameDetailPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  const summary = await gameSummary(code);
  if (!meta || !summary) notFound();

  const draws = await recentDraws(code, 50);
  const base = `/app/games/${code}`;

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span><span>{meta.name}</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">{meta.category} / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">{meta.name}</h1>
          <p className="page-lede">
            收录 {summary.first_date ?? '—'} 至 {summary.last_date ?? '—'} 的历史数据。
            号码统计用于回看历史分布，不构成中奖建议。
          </p>
        </div>
      </header>
      <div className="metric-grid" aria-label={`${meta.name}数据摘要`}>
        <div className="metric-card">
          <span className="metric-label">历史期数</span>
          <strong className="metric-value">{summary.count.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">已收录开奖</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">累计销售额</span>
          <strong className="metric-value">{fmtYuan(summary.total_sales)}</strong>
          <span className="metric-note">历史合计</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">平均每期销售</span>
          <strong className="metric-value">{fmtYuan(summary.avg_sales)}</strong>
          <span className="metric-note">历史均值</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">号码范围</span>
          <strong className="metric-value">
            {String(meta.mainMin).padStart(2, '0')} – {String(meta.mainMax).padStart(2, '0')}
          </strong>
          <span className="metric-note">每期 {meta.mainCount} 个主号码</span>
        </div>
      </div>
      <div className="section-heading">
        <div><h2>继续探索</h2><p>从不同角度查看这组数据。</p></div>
      </div>
      <nav className="quick-links" aria-label="数据分析">
        <Link className="quick-link" href={`${base}/numbers`}>
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 18V6M4 18h16M7 14l3-4 3 2 5-6"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>号码冷热分析</strong>
            <small>频次、遗漏、结构、区间、趋势、尾数</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href={`${base}/trend`}>
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M21 7v6h-6"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>销量与奖池走势</strong>
            <small>按年 / 月 / 期查看销量与奖池</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href={`${base}/predict`}>
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>模型预测实验</strong>
            <small>贝叶斯 + 马尔可夫 + LSTM 融合</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href={`${base}/cover`}>
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>选号工具（覆盖矩阵）</strong>
            <small>心水池 → 最省注数的覆盖组合</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
      </nav>
      <div className="section-heading">
        <div><h2>最近 50 期开奖</h2><p>按开奖日期倒序排列，号码颜色仅用于区分主号与特别号。</p></div>
        {draws.length > 0 && (
          <span className="section-hint">
            共 {draws.length} 期<span className="hint-mobile"> · 左右滑动查看金额</span>
          </span>
        )}
      </div>
      {draws.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有开奖记录</strong>
          <span className="empty-text">在后台执行一次采集，数据写入后这里会自动显示。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail">
            <caption className="sr-only">{meta.name}最近 50 期开奖记录，按期号倒序</caption>
            <thead>
              <tr>
                <th>期号</th>
                <th>开奖日期</th>
                <th>开奖号码</th>
                <th className="num">销售额</th>
                <th className="num">奖池</th>
              </tr>
            </thead>
            <tbody>
              {draws.map((d, index) => (
                <DrawTableRow key={d.issue} draw={d} hasSpecial={meta.hasSpecial} latest={index === 0} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function DrawTableRow({ draw, hasSpecial, latest }: { draw: DrawRow; hasSpecial: boolean; latest: boolean }) {
  const main: string[] = JSON.parse(draw.numbers_main);
  const special: string[] = JSON.parse(draw.numbers_special);
  return (
    <tr className={latest ? 'is-latest' : undefined}>
      <td><span className="issue-cell">{draw.issue}</span>{latest && <span className="latest-pill">最新</span>}</td>
      <td><span className="draw-date">{draw.draw_date}</span></td>
      <td><Numbers main={main} special={special} hasSpecial={hasSpecial} /></td>
      <td className="num">{fmtYuan(draw.sales_amount)}</td>
      <td className="num">{fmtYuan(draw.pool_amount)}</td>
    </tr>
  );
}
