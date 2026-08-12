'use client';

import { useEffect, useState, useTransition } from 'react';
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

  useEffect(() => {
    const hasRunning = jobs.some(j => j.status === 'running' || j.status === 'pending');
    if (!hasRunning) return;
    const t = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [jobs, router]);

  const onCancel = (jobUuid: string) => {
    if (!confirm(`确认取消 job ${jobUuid}？`)) return;
    startTransition(async () => {
      const r = await cancelJobAction(jobUuid);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  const onRollback = (jobUuid: string) => {
    if (!confirm(`确认回滚 job ${jobUuid}？将删除该批次所有 draws。`)) return;
    startTransition(async () => {
      const r = await rollbackJobAction(jobUuid);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  if (jobs.length === 0) {
    return (
      <section className="recent-jobs">
        <h3>Recent jobs</h3>
        <p className="muted">暂无任务</p>
      </section>
    );
  }

  return (
    <section className="recent-jobs">
      <h3>Recent jobs</h3>
      {err && <p className="collect-error">{collectErrorMessage(err)}</p>}
      <table className="draws">
        <thead>
          <tr>
            <th>UUID</th>
            <th>彩种</th>
            <th>状态</th>
            <th>耗时</th>
            <th>batch</th>
            <th style={{ width: 180 }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => {
            const badge = jobStatusBadge(j.status);
            return (
              <tr key={j.jobUuid}>
                <td><code style={{ fontSize: 11 }}>{j.jobUuid.slice(0, 8)}</code></td>
                <td>{j.gameCode}</td>
                <td><span className={badge.className}>{badge.label}</span></td>
                <td>{jobDuration(j.startedAt, j.finishedAt)}</td>
                <td><code style={{ fontSize: 11 }}>{j.batchId.slice(0, 8)}</code></td>
                <td>
                  <a
                    href={`/admin/logs/${encodeURIComponent(j.jobUuid)}`}
                    className="btn btn-collect"
                    title="查看日志"
                  >日志</a>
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
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}