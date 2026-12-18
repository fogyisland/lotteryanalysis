import Link from 'next/link';
import { GAMES } from '@/app/lib/games';
import { gameSummaries } from '@/app/lib/db';

export const dynamic = 'force-dynamic';

export default async function AppHome({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const { notice } = await searchParams;
  // 一次 GROUP BY 取回全部彩种的汇总（早先是 8 次全表聚合）。
  const summaries = await gameSummaries();
  const rows = GAMES.map((meta) => ({ meta, summary: summaries.get(meta.code) }));
  const totalDraws = rows.reduce((sum, r) => sum + (r.summary?.count ?? 0), 0);
  const covered = rows.filter((r) => (r.summary?.count ?? 0) > 0).length;

  return (
    <>
      <header className="page-intro">
        <div>
          <span className="eyebrow">阶段二 · 个人空间</span>
          <h1 className="page-title">欢迎回来</h1>
          <p className="page-lede">这里集中展示开奖数据、号码分析与模型实验。数据用于统计学习，不构成任何购彩建议。</p>
        </div>
      </header>

      {notice === 'admin_only' && (
        <div className="notice-card warn" role="alert">
          <h3>无权访问后台管理</h3>
          <p>当前账号不是管理员，后台管理界面仅限管理员进入。你仍可正常使用个人空间的全部数据功能。</p>
        </div>
      )}

      <div className="metric-grid" aria-label="个人数据概览">
        <div className="metric-card">
          <span className="metric-label">可用彩种</span>
          <strong className="metric-value">{rows.length}</strong>
          <span className="metric-note">已收录数据来源</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">已采集期数</span>
          <strong className="metric-value">{totalDraws.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">历史开奖记录</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">有数据彩种</span>
          <strong className="metric-value">{covered}</strong>
          <span className="metric-note">可进行号码分析</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">分析方法</span>
          <strong className="metric-value">03</strong>
          <span className="metric-note">贝叶斯 · 马尔可夫 · LSTM</span>
        </div>
      </div>

      <div className="section-heading">
        <div><h2>快速开始</h2><p>从下面选一个方向继续探索。</p></div>
      </div>
      <nav className="quick-links" aria-label="个人区快捷入口">
        <Link className="quick-link" href="/app/games">
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>数据中心</strong>
            <small>按机构浏览 8 个彩种的开奖与统计</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href="/app/games/ssq/numbers">
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 18V6M4 18h16M7 14l3-4 3 2 5-6"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>号码冷热分析</strong>
            <small>频次、遗漏、结构、区间、趋势、尾数</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
        <Link className="quick-link" href="/app/games/ssq/predict">
          <span className="quick-link-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>
          </span>
          <span className="quick-link-text">
            <strong>模型预测实验</strong>
            <small>贝叶斯 + 马尔可夫 + LSTM 融合（也可在下面直接选彩种）</small>
          </span>
          <span className="quick-link-arrow" aria-hidden="true">→</span>
        </Link>
      </nav>

      {/* 选彩种再预测：原来「模型预测实验」的快捷入口写死成双色球，
          想预测别的彩种只能退回数据中心重选 —— 这里给出直接的选择入口。 */}
      <div className="section-heading" id="predict-picker">
        <div>
          <h2>选择彩种开始预测</h2>
          <p>
            点一个彩种直接进入它的模型实验；进去之后页面顶部还能随时切换彩种
            （切换时停留在同一个模块）。
          </p>
        </div>
      </div>

      <nav className="game-picker" aria-label="选择彩种开始预测">
        {rows.map(({ meta, summary }) => (
          <Link
            key={meta.code}
            href={`/app/games/${meta.code}/predict`}
            className="game-picker-item"
          >
            <strong>{meta.name}</strong>
            <small>{meta.code.toUpperCase()}</small>
            <span className="game-picker-count">
              {summary?.count ? `${summary.count.toLocaleString('zh-CN')} 期` : '暂无数据'}
            </span>
          </Link>
        ))}
      </nav>

      <div className="notice-card">
        <h3>关于三个界面阶段</h3>
        <p>
          <strong>公开首页</strong>介绍项目与接入方式；<strong>个人空间</strong>提供开奖数据与分析实验；
          <strong>后台管理</strong>由管理员维护采集任务、通知渠道与系统设置。
        </p>
      </div>
    </>
  );
}
