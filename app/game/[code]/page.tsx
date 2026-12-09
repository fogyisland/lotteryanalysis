import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '../../lib/games';
import { gameSummary, recentDraws, type DrawRow } from '../../lib/db';
import Numbers from './Numbers';

function fmtYuan(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} 元`;
}

export default async function GamePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  const summary = await gameSummary(code);
  if (!meta || !summary) notFound();

  const draws = await recentDraws(code, 50);

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/game">数据中心</Link><span aria-hidden="true">/</span><span>{meta.name}</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">彩种详情 / {meta.code.toUpperCase()}</span>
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
        <div>
          <h2>继续探索</h2>
          <p>从不同角度查看这组数据。</p>
        </div>
      </div>
      <nav className="quick-links" aria-label="数据分析">
        <Link className="quick-link" href={`/game/${code}/numbers`}>
          <span>号码冷热分析</span><span aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href={`/game/${code}/trend`}>
          <span>销量与奖池走势</span><span aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href={`/game/${code}/predict`}>
          <span>模型预测实验</span><span aria-hidden="true">→</span>
        </Link>
      </nav>
      <div className="section-heading">
        <div>
          <h2>最近 50 期开奖</h2>
          <p>按开奖日期倒序排列，号码颜色仅用于区分主号与特别号。</p>
        </div>
      </div>
      {draws.length === 0 ? (
        <div className="empty">暂无数据</div>
      ) : (
        <div className="table-wrap">
          <table className="draws">
            <thead>
              <tr>
                <th>期号</th>
                <th>开奖日期</th>
                <th>开奖号码</th>
                <th>销售额</th>
                <th>奖池</th>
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
    <tr>
      <td><span className="issue-cell">{draw.issue}</span>{latest && <span className="latest-pill">最新</span>}</td>
      <td>{draw.draw_date}</td>
      <td><Numbers main={main} special={special} hasSpecial={hasSpecial} /></td>
      <td>{fmtYuan(draw.sales_amount)}</td>
      <td>{fmtYuan(draw.pool_amount)}</td>
    </tr>
  );
}
