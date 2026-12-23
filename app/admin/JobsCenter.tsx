'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Job, JobStatusCount } from '../../src/lib/jobs/db';
import { jobStatusBadge, jobDuration } from '../../src/lib/jobs/status';
import { cancelJobAction, rollbackJobAction } from './(authed)/actions';
import { cleanupFinishedJobsAction, rerunFailedJobAction } from './(authed)/jobs/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError } from './(authed)/action-types';
import { SHARED_ERROR_LABELS } from './error-labels';

const POLL_MS = 5000;

type FilterKey = 'all' | 'active' | 'failed' | 'done' | 'closed';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '运行中' },
  { key: 'failed', label: '失败' },
  { key: 'done', label: '已完成' },
  { key: 'closed', label: '已取消/回滚' },
];

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

const CLEANUP_ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_days: '清理天数不合法',
  cleanup_failed: '清理失败，请稍后重试',
};

const RERUN_ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  not_found: '任务不存在或已被清理',
  not_failed: '只有失败任务可重跑',
  job_running: '该彩种已有任务在运行，请稍后再试',
  spawn_failed: '重跑启动失败，请稍后重试',
};

interface JobsQuery {
  game: string;
  status: FilterKey;
  from: string;
  to: string;
}

function buildHref(query: JobsQuery, patch: Record<string, string | number | null>): string {
  const params = new URLSearchParams();
  if (query.game) params.set('game', query.game);
  if (query.status !== 'all') params.set('status', query.status);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === '') params.delete(key);
    else params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `/admin/jobs?${search}` : '/admin/jobs';
}

export function JobsCenter({
  jobs,
  total,
  page,
  pageSize,
  query,
  statusCounts,
  games,
}: {
  jobs: Job[];
  total: number;
  page: number;
  pageSize: number;
  query: JobsQuery;
  statusCounts: JobStatusCount[];
  games: Array<{ code: string; name: string }>;
}) {
  const router = useRouter();
  const [err, setErr] = useState<CollectError | null>(null);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [cleanupNotice, setCleanupNotice] = useState<string | null>(null);
  const [isCleaning, startCleanup] = useTransition();
  const [, startRowAction] = useTransition();

  useEffect(() => {
    const hasRunning = jobs.some((job) => job.status === 'running' || job.status === 'pending');
    if (!hasRunning) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [jobs, router]);

  const counts = useMemo(() => {
    const countOf = (statuses: string[]): number =>
      statusCounts
        .filter((entry) => statuses.includes(entry.status))
        .reduce((sum, entry) => sum + entry.count, 0);
    return {
      all: statusCounts.reduce((sum, entry) => sum + entry.count, 0),
      active: countOf(['running', 'pending']),
      failed: countOf(['failed']),
      done: countOf(['done']),
      closed: countOf(['cancelled', 'rolled_back']),
    };
  }, [statusCounts]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasFilters = Boolean(query.game || query.from || query.to || query.status !== 'all');

  const onCancel = (jobUuid: string) => {
    if (!confirm(`确认取消任务 ${jobUuid.slice(0, 8)}？`)) return;
    setErr(null);
    setCleanupError(null);
    setCleanupNotice(null);
    startRowAction(async () => {
      try {
        const result = await cancelJobAction(jobUuid);
        if (!result.ok) {
          setErr(result.error);
          return;
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setCleanupError('请求失败，请稍后重试');
      }
    });
  };

  const onRollback = (jobUuid: string) => {
    if (!confirm(`确认回滚任务 ${jobUuid.slice(0, 8)}？将删除该批次写入的所有开奖记录。`)) return;
    setErr(null);
    setCleanupError(null);
    setCleanupNotice(null);
    startRowAction(async () => {
      try {
        const result = await rollbackJobAction(jobUuid);
        if (!result.ok) {
          setErr(result.error);
          return;
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setCleanupError('请求失败，请稍后重试');
      }
    });
  };

  const onRerun = (job: Job) => {
    if (!confirm(`重跑失败任务 ${job.jobUuid.slice(0, 8)}（彩种 ${job.gameCode}）？将按当前采集范围重新抓取。`)) return;
    setErr(null);
    setCleanupError(null);
    setCleanupNotice(null);
    startRowAction(async () => {
      try {
        const result = await rerunFailedJobAction(job.jobUuid);
        if (!result.ok) {
          setCleanupError(RERUN_ERROR_LABELS[result.error] ?? '重跑失败');
          return;
        }
        setCleanupNotice(`已重新提交任务 ${result.jobUuid.slice(0, 8)}`);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setCleanupError('请求失败，请稍后重试');
      }
    });
  };

  const onCleanup = () => {
    if (!confirm('清理 7 天前已结束的任务记录？开奖数据不会受影响。')) return;
    setErr(null);
    setCleanupError(null);
    setCleanupNotice(null);
    startCleanup(async () => {
      try {
        const result = await cleanupFinishedJobsAction(7);
        if (!result.ok) {
          setCleanupError(CLEANUP_ERROR_LABELS[result.error] ?? '清理失败');
        } else {
          setCleanupNotice(`已清理 ${result.deleted} 条历史任务`);
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setCleanupError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <>
      <section className="admin-action-panel" aria-labelledby="cleanup-heading">
        <div>
          <h3 id="cleanup-heading">任务记录清理</h3>
          <p className="muted">
            删除 7 天前已结束（完成 / 失败 / 取消 / 回滚）的任务行；
            运行中的任务与开奖数据不受影响。保留天数可在「通知与调度」中调整。
          </p>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn" onClick={onCleanup} disabled={isCleaning}>
            {isCleaning ? '清理中…' : '清理 7 天前已结束任务'}
          </button>
        </div>
      </section>

      {cleanupError && <p className="collect-error" role="alert">{cleanupError}</p>}
      {cleanupNotice && <p className="save-success" role="status">{cleanupNotice}</p>}
      {err && <p className="collect-error" role="alert">{collectErrorMessage(err)}</p>}

      <form className="admin-filter-bar" method="get" action="/admin/jobs">
        {query.status !== 'all' && <input type="hidden" name="status" value={query.status} />}
        <label className="admin-filter-field">
          <span>彩种</span>
          <select name="game" defaultValue={query.game}>
            <option value="">全部彩种</option>
            {games.map((game) => (
              <option key={game.code} value={game.code}>{game.name}（{game.code}）</option>
            ))}
          </select>
        </label>
        <label className="admin-filter-field">
          <span>开始日期起</span>
          <input type="date" name="from" defaultValue={query.from} />
        </label>
        <label className="admin-filter-field">
          <span>开始日期止</span>
          <input type="date" name="to" defaultValue={query.to} />
        </label>
        <div className="admin-filter-actions">
          <button type="submit" className="btn">筛选</button>
          <Link className="btn" href={buildHref({ ...query, status: 'all' }, { game: null, from: null, to: null })}>
            重置
          </Link>
        </div>
      </form>

      <div className="admin-filter-tabs" role="group" aria-label="任务状态筛选">
        {FILTERS.map((item) => {
          const active = query.status === item.key;
          return (
            <Link
              key={item.key}
              href={buildHref({ ...query, status: item.key }, { page: null })}
              /*
                这些是链接（点了会整页重载），不是开关按钮 —— `aria-pressed`
                只适用于 toggle button。当前筛选用 `aria-current="page"`，
                读屏才会念「当前页」。
              */
              aria-current={active ? 'page' : undefined}
              className={`admin-filter-chip${active ? ' active' : ''}`}
            >
              {item.label}
              <span className="admin-filter-count">{counts[item.key]}</span>
            </Link>
          );
        })}
      </div>

      {jobs.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">
            {hasFilters ? '没有符合条件的任务' : '还没有采集任务'}
          </strong>
          <span className="empty-text">
            {hasFilters
              ? '换一个彩种、状态或日期范围试试。'
              : '到「采集控制」启动一次采集后，任务会显示在这里。'}
          </span>
        </div>
      ) : (
        <>
          <div className="admin-list-toolbar">
            <span className="admin-list-count">
              共 <strong>{total.toLocaleString('zh-CN')}</strong> 条 · 第 {page} / {totalPages} 页
            </span>
          </div>
          <div className="table-wrap">
            <table className="draws admin-jobs-table table-cards">
              <thead>
                <tr>
                  <th>任务编号</th>
                  <th>彩种</th>
                  <th>范围</th>
                  <th>状态</th>
                  <th>开始时间</th>
                  <th className="num">运行时长</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => {
                  const badge = jobStatusBadge(job.status);
                  return (
                    <tr key={job.jobUuid}>
                      <td data-label="任务编号"><code>{job.jobUuid.slice(0, 8)}</code></td>
                      <td data-label="彩种">{job.gameCode || '—'}</td>
                      <td data-label="范围">{job.scope === 'all' ? '批量' : '单彩种'}</td>
                      <td data-label="状态"><span className={badge.className}>{badge.label}</span></td>
                      <td data-label="开始时间">{formatDateTime(job.startedAt)}</td>
                      <td className="num" data-label="运行时长">{jobDuration(job.startedAt, job.finishedAt)}</td>
                      <td data-label="操作">
                        <span className="row-actions">
                          <Link
                            href={`/admin/logs/${encodeURIComponent(job.jobUuid)}`}
                            className="btn btn-collect"
                            title="查看任务日志"
                          >日志</Link>
                          {(job.status === 'running' || job.status === 'pending') && (
                            <button
                              type="button"
                              className="btn btn-collect"
                              onClick={() => onCancel(job.jobUuid)}
                            >取消</button>
                          )}
                          {job.status === 'failed' && job.gameCode && (
                            <button
                              type="button"
                              className="btn btn-collect"
                              onClick={() => onRerun(job)}
                            >重跑</button>
                          )}
                          {job.status === 'failed' && (
                            <button
                              type="button"
                              className="btn btn-collect btn-danger"
                              onClick={() => onRollback(job.jobUuid)}
                            >回滚</button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <nav className="admin-pagination" aria-label="任务分页">
              {page <= 1 ? (
                <span className="btn is-disabled" aria-disabled="true">上一页</span>
              ) : (
                <Link className="btn" href={buildHref(query, { page: page - 1 })}>上一页</Link>
              )}
              <span className="admin-pagination-info">第 {page} / {totalPages} 页</span>
              {page >= totalPages ? (
                <span className="btn is-disabled" aria-disabled="true">下一页</span>
              ) : (
                <Link className="btn" href={buildHref(query, { page: page + 1 })}>下一页</Link>
              )}
            </nav>
          )}
        </>
      )}
    </>
  );
}
