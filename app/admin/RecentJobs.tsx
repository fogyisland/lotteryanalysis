'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Job } from '../../src/lib/jobs/db';
import { jobStatusBadge, jobDuration } from '../../src/lib/jobs/status';
import { cancelJobAction, rollbackJobAction } from './(authed)/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError } from './(authed)/action-types';

const POLL_MS = 5000;

export function RecentJobs({ jobs }: { jobs: Job[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [err, setErr] = useState<CollectError | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  useEffect(() => {
    const hasRunning = jobs.some(j => j.status === 'running' || j.status === 'pending');
    if (!hasRunning) return;
    const t = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [jobs, router]);

  const onCancel = (jobUuid: string) => {
    if (!confirm(`确认取消 job ${jobUuid}？`)) return;
    setErr(null);
    setRequestError(null);
    startTransition(async () => {
      try {
        const r = await cancelJobAction(jobUuid);
        if (!r.ok) {
          setErr(r.error);
          return;
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setRequestError('请求失败，请稍后重试');
      }
    });
  };

  const onRollback = (jobUuid: string) => {
    if (!confirm(`确认回滚 job ${jobUuid}？将删除该批次所有 draws。`)) return;
    setErr(null);
    setRequestError(null);
    startTransition(async () => {
      try {
        const r = await rollbackJobAction(jobUuid);
        if (!r.ok) {
          setErr(r.error);
          return;
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setRequestError('请求失败，请稍后重试');
      }
    });
  };

  if (jobs.length === 0) {
    return (
      <section className="recent-jobs">
        <div className="section-heading"><h3>最近任务</h3></div>
        <p className="empty">暂无任务。启动采集后，任务进度会显示在这里。</p>
      </section>
    );
  }

  return (
    <section className="recent-jobs">
      <div className="section-heading">
        <div><h3>最近任务</h3><p>运行中的任务每 5 秒自动刷新一次</p></div>
      </div>
      {err && <p className="collect-error" role="alert">{collectErrorMessage(err)}</p>}
      {requestError && <p className="collect-error" role="alert">{requestError}</p>}
      <div className="table-wrap">
        <table className="draws table-cards">
          <thead>
            <tr>
              <th>任务编号</th>
              <th>彩种</th>
              <th>状态</th>
              <th className="num">运行时长</th>
              <th>批次</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => {
              const badge = jobStatusBadge(j.status);
              return (
                <tr key={j.jobUuid}>
                  <td data-label="任务编号"><code>{j.jobUuid.slice(0, 8)}</code></td>
                  <td data-label="彩种">{j.gameCode}</td>
                  <td data-label="状态"><span className={badge.className}>{badge.label}</span></td>
                  <td className="num" data-label="运行时长">{jobDuration(j.startedAt, j.finishedAt)}</td>
                  <td data-label="批次"><code>{j.batchId.slice(0, 8)}</code></td>
                  <td data-label="操作">
                    <span className="row-actions">
                      <Link
                        href={`/admin/logs/${encodeURIComponent(j.jobUuid)}`}
                        className="btn btn-collect"
                        title="查看日志"
                      >日志</Link>
                      {j.status === 'running' && (
                        <button type="button" className="btn btn-collect" onClick={() => onCancel(j.jobUuid)}>取消</button>
                      )}
                      {j.status === 'failed' && (
                        <button
                          type="button"
                          className="btn btn-collect btn-danger"
                          onClick={() => onRollback(j.jobUuid)}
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
    </section>
  );
}
