import { adminListGames } from '../../../lib/db';
import Link from 'next/link';
import {
  countAdminDraws,
  queryAdminDraws,
  queryDataStats,
  type DrawShardFilter,
} from '../../../lib/admin-data';
import { pool } from '../../../../src/lib/db/client';
import { listLegacyBoundaries } from '../../../../src/lib/lottery/shards';
import { DrawsManager } from '../../DrawsManager';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 30;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface DataPageProps {
  searchParams: Promise<{
    game?: string; issue?: string; from?: string; to?: string; shard?: string; page?: string;
  }>;
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function parsePage(raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return 1;
  return Math.min(value, 100000);
}

/** 分片筛选只认这三个值，其他一律当作「全部」。 */
function parseShard(raw: string | undefined): DrawShardFilter {
  return raw === 'current' || raw === 'legacy' ? raw : 'all';
}

export default async function DataPage({ searchParams }: DataPageProps) {
  const params = await searchParams;
  const gameFilter = params.game?.trim() || '';
  const issueFilter = params.issue?.trim() || '';
  // 非法日期直接丢弃，避免把脏字符串带进 SQL 参数（虽然已参数化，但保持筛选语义清晰）
  const fromFilter = params.from && DATE_RE.test(params.from) ? params.from : '';
  const toFilter = params.to && DATE_RE.test(params.to) ? params.to : '';
  const shardFilter = parseShard(params.shard);
  const page = parsePage(params.page);
  const legacyBoundaries = listLegacyBoundaries();

  const query = {
    game: gameFilter,
    issue: issueFilter,
    from: fromFilter,
    to: toFilter,
    shard: shardFilter,
  };

  const [stats, games, draws, total] = await Promise.all([
    queryDataStats(pool),
    adminListGames(),
    queryAdminDraws(pool, {
      gameCode: gameFilter || undefined,
      keyword: issueFilter || undefined,
      from: fromFilter || undefined,
      to: toFilter || undefined,
      shard: shardFilter,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    countAdminDraws(pool, {
      gameCode: gameFilter || undefined,
      keyword: issueFilter || undefined,
      from: fromFilter || undefined,
      to: toFilter || undefined,
      shard: shardFilter,
    }),
  ]);

  return (
    <section>
      <header className="page-intro">
        <div>
          <span className="eyebrow">数据维护</span>
          <h1 className="page-title">数据管理</h1>
          <p className="page-lede">
            查看各彩种的数据覆盖情况与开奖记录。可按彩种、期号、开奖日期筛选，
            支持编辑补录、单条删除、批量删除与导出 CSV。
          </p>
        </div>
      </header>

      <div className="metric-grid admin-metrics" aria-label="数据概况">
        <div className="metric-card">
          <span className="metric-label">彩种</span>
          <strong className="metric-value">{stats.gameCount}</strong>
          <span className="metric-note">已登记数据源</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">开奖期数</span>
          <strong className="metric-value">{stats.drawCount.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">最近开奖 {stats.latestDrawDate ?? '—'}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">奖级记录</span>
          <strong className="metric-value">{stats.prizeTierCount.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">随开奖导入</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">中奖地区</span>
          <strong className="metric-value">{stats.winnerRegionCount.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">最近采集 {formatDate(stats.latestFetchAt)}</span>
        </div>
      </div>

      <div className="section-heading">
        <div>
          <h2>彩种覆盖</h2>
          <p>数据量、时间范围与最近采集时间</p>
        </div>
      </div>
      {games.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">数据库还没有彩种记录</strong>
          <span className="empty-text">访问采集控制页会自动补齐默认彩种。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws admin-coverage-table">
            <thead>
              <tr>
                <th>彩种</th>
                <th>来源</th>
                <th className="num">期数</th>
                <th>首期日期</th>
                <th>最近开奖</th>
                <th>最近采集</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {games.map((game) => (
                <tr key={game.code}>
                  <td>
                    <strong>{game.name}</strong> <span className="game-code">{game.code}</span>
                  </td>
                  <td><code>{game.source}</code></td>
                  <td className="num">{game.count.toLocaleString('zh-CN')}</td>
                  <td>{game.first_issue_date ?? '—'}</td>
                  <td>{game.last_draw_date ?? '—'}</td>
                  <td>{formatDate(game.last_fetched_at)}</td>
                  <td>
                    <Link className="btn btn-collect" href={`/admin/data?game=${encodeURIComponent(game.code)}`}>
                      查看记录
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-heading">
        <div>
          <h2>开奖记录</h2>
          <p>按筛选条件分页浏览，勾选后可批量删除或导出</p>
        </div>
      </div>

      <form className="admin-filter-bar" method="get" action="/admin/data">
        <label className="admin-filter-field">
          <span>彩种</span>
          <select name="game" defaultValue={gameFilter}>
            <option value="">全部彩种</option>
            {games.map((game) => (
              <option key={game.code} value={game.code}>{game.name}（{game.code}）</option>
            ))}
          </select>
        </label>
        <label className="admin-filter-field">
          <span>期号</span>
          <input
            type="search"
            name="issue"
            defaultValue={issueFilter}
            placeholder="按期号模糊搜索，如 2026140"
          />
        </label>
        <label className="admin-filter-field">
          <span>开奖日期起</span>
          <input type="date" name="from" defaultValue={fromFilter} />
        </label>
        <label className="admin-filter-field">
          <span>开奖日期止</span>
          <input type="date" name="to" defaultValue={toFilter} />
        </label>
        <label className="admin-filter-field">
          <span>数据分片</span>
          <select name="shard" defaultValue={shardFilter}>
            <option value="all">全部</option>
            <option value="current">现行数据（参与统计）</option>
            <option value="legacy">历史遗留（不参与统计）</option>
          </select>
        </label>
        <div className="admin-filter-actions">
          <button type="submit" className="btn">筛选</button>
          <Link className="btn" href="/admin/data">重置</Link>
        </div>
      </form>

      {legacyBoundaries.length > 0 && (
        <p className="admin-hint-note">
          <span aria-hidden="true">ⓘ</span>
          有分片的彩种：{legacyBoundaries.map((b) => `${b.code}（${b.legacyBefore} 之前为历史遗留）`).join('、')}。
          历史遗留分片保留备查，但不参与频次统计、随机性检验与模型训练。
        </p>
      )}

      <DrawsManager
        draws={draws}
        games={games}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
        query={query}
        legacyBoundaries={legacyBoundaries}
      />
    </section>
  );
}
