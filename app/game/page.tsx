import { GAMES } from '../lib/games';
import { gameSummary } from '../lib/db';
import { GameCatalog } from './GameCatalog';

// 这个页面读实时开奖统计（期数、累计销售额）。
//
// 不能让它在构建期被静态预渲染：
//   · 预渲染需要构建时连数据库 —— 部署就变成「必须先备好库才能 build」；
//   · 更要命的是预渲染出来的是**构建那一刻的快照**，服务器每天采集完新数据，
//     这个页面仍然显示旧期数，直到有人重新构建为止。
// 强制按请求渲染：构建期不碰数据库，页面数据永远是最新的。
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const rows = await Promise.all(
    GAMES.map(async (g) => ({ meta: g, summary: await gameSummary(g.code) })),
  );

  const totals = rows.reduce(
    (acc, r) => {
      acc.draws += r.summary?.count ?? 0;
      if (r.summary?.total_sales) acc.sales += r.summary.total_sales;
      return acc;
    },
    { draws: 0, sales: 0 },
  );

  return (
    <>
      <header className="page-intro">
        <div>
          <span className="eyebrow">开奖数据总览</span>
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
          <strong className="metric-value">{(totals.sales / 100 / 1e8).toFixed(2)} 亿</strong>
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
