import { pool } from '../../../../src/lib/db/client';
import { queryJobs, queryJobStatusCounts, type JobStatus } from '../../../../src/lib/jobs/db';
import { SOURCES } from '../../../../src/lib/sources/registry';
import { JobsCenter } from '../../JobsCenter';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type FilterKey = 'all' | 'active' | 'failed' | 'done' | 'closed';

const STATUS_FILTERS: Record<FilterKey, JobStatus[] | undefined> = {
  all: undefined,
  active: ['running', 'pending'],
  failed: ['failed'],
  done: ['done'],
  closed: ['cancelled', 'rolled_back'],
};

interface JobsPageProps {
  searchParams: Promise<{
    game?: string; status?: string; from?: string; to?: string; page?: string;
  }>;
}

const VALID_FILTERS: FilterKey[] = ['all', 'active', 'failed', 'done', 'closed'];

function toFilterKey(raw: string | undefined): FilterKey {
  return VALID_FILTERS.includes(raw as FilterKey) ? (raw as FilterKey) : 'all';
}

export default async function JobsPage({ searchParams }: JobsPageProps) {
  const params = await searchParams;
  const game = SOURCES.some((source) => source.code === params.game) ? (params.game as string) : '';
  const statusKey = toFilterKey(params.status);
  const from = params.from && DATE_RE.test(params.from) ? params.from : '';
  const to = params.to && DATE_RE.test(params.to) ? params.to : '';
  const page = Math.min(Math.max(1, Number(params.page) || 1), 100000);

  const [result, filteredCounts, globalCounts] = await Promise.all([
    queryJobs(pool, {
      gameCode: game || undefined,
      statuses: STATUS_FILTERS[statusKey],
      from: from || undefined,
      to: to || undefined,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    queryJobStatusCounts(pool, {
      gameCode: game || undefined,
      from: from || undefined,
      to: to || undefined,
    }),
    queryJobStatusCounts(pool),
  ]);

  const countOf = (counts: Array<{ status: string; count: number }>, status: string): number =>
    counts.find((entry) => entry.status === status)?.count ?? 0;

  const active = countOf(globalCounts, 'running') + countOf(globalCounts, 'pending');
  const globalTotal = globalCounts.reduce((sum, entry) => sum + entry.count, 0);

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">运营</span>
          <h2 className="page-title">任务中心</h2>
          <p className="page-lede">
            按彩种、状态与开始日期筛选采集任务；失败任务可回滚该批次写入的开奖数据，
            也可直接重跑最近几期。运行中的任务每 5 秒自动刷新。
          </p>
        </div>
      </header>

      <div className="metric-grid admin-metrics" aria-label="任务概况">
        <div className="metric-card">
          <span className="metric-label">任务总数</span>
          <strong className="metric-value">{globalTotal.toLocaleString('zh-CN')}</strong>
          <span className="metric-note">库内全部任务记录</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">进行中</span>
          <strong className="metric-value">{active}</strong>
          <span className="metric-note">运行中或等待启动</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">失败</span>
          <strong className="metric-value">{countOf(globalCounts, 'failed')}</strong>
          <span className="metric-note">可回滚或重跑</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">已完成</span>
          <strong className="metric-value">{countOf(globalCounts, 'done')}</strong>
          <span className="metric-note">成功写入记录</span>
        </div>
      </div>

      <JobsCenter
        jobs={result.jobs}
        total={result.total}
        page={page}
        pageSize={PAGE_SIZE}
        query={{ game, status: statusKey, from, to }}
        statusCounts={filteredCounts}
        games={SOURCES.map((source) => ({ code: source.code, name: source.name }))}
      />
    </section>
  );
}
