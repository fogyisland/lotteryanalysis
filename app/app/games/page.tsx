import Link from 'next/link';
import { GAMES } from '@/app/lib/games';
import { gameSummaries } from '@/app/lib/db';
import { formatMoney } from '@/app/lib/trend';
import { GameCatalog } from '@/app/game/GameCatalog';

export const dynamic = 'force-dynamic';

export default async function GamesPage() {
  // 一次 GROUP BY 取回全部彩种的汇总（早先是 8 次全表聚合）。
  const summaries = await gameSummaries();
  const rows = GAMES.map((meta) => ({ meta, summary: summaries.get(meta.code) }));

  const totals = rows.reduce(
    (acc, r) => {
      acc.draws += r.summary?.count ?? 0;
      // gameSummary 已把 DECIMAL 字符串转成 number（见 app/lib/db.ts）。
      acc.sales += r.summary?.total_sales ?? 0;
      return acc;
    },
    { draws: 0, sales: 0 },
  );

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span><span>数据中心</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">数据集市</span>
          <h1 className="page-title">数据中心</h1>
          <p className="page-lede">按彩种浏览历史开奖、号码结构与趋势。数据用于统计分析，不代表未来开奖结果。</p>
        </div>
      </header>
      <div className="metric-grid" aria-label="数据概况">
        <div className="metric-card">
          <span className="metric-label">收录彩种</span>
          <strong className="metric-value">{rows.length}</strong>
          <span className="metric-note">福利彩票与体育彩票</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">历史开奖</span>
          <strong className="metric-value">{totals.draws.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">已入库期数</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">累计销售额</span>
          <strong className="metric-value">{formatMoney(totals.sales)}</strong>
          <span className="metric-note">按来源公开数据汇总</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">分析方法</span>
          <strong className="metric-value">03</strong>
          <span className="metric-note">贝叶斯 · 马尔可夫 · LSTM</span>
        </div>
      </div>
      <div className="section-heading">
        <div>
          <h2>选择一个彩种</h2>
          <p>进入详情查看开奖记录，或继续做号码分析。</p>
        </div>
      </div>
      <GameCatalog items={rows} />
    </>
  );
}
