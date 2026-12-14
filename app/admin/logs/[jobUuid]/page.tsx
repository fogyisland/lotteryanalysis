import { notFound, redirect } from 'next/navigation';
import { readFile, stat } from 'node:fs/promises';
import { getJob } from '../../../../src/lib/jobs/db';
import { jobStatusBadge } from '../../../../src/lib/jobs/status';
import { getActiveSession } from '../../../../src/lib/auth/session';
import { LogStream } from './LogStream';

export default async function LogPage({
  params,
}: {
  params: Promise<{ jobUuid: string }>;
}): Promise<React.ReactNode> {
  // 与 /admin/logs 同理：不在 (authed) 路由组里，必须自己校验 epoch
  // （「强制下线」后立刻失效）。
  const session = await getActiveSession();
  if (!session) {
    redirect('/admin/login');
  }

  const { jobUuid } = await params;
  const job = (await getJob(jobUuid))!;
  if (!job) notFound();

  let initialContent = '';
  let initialOffset = 0;
  let fileExists = false;
  try {
    const info = await stat(job.logPath);
    initialOffset = info.size;
    if (initialOffset > 0) {
      initialContent = await readFile(job.logPath, 'utf8');
      fileExists = true;
    }
  } catch {
    fileExists = false;
  }

  return (
    <section className="admin-main log-page">
      <header className="log-header">
        <div className="log-topline">
          <a href="/admin" className="btn btn-collect">← 返回控制台</a>
          <span className={jobStatusBadge(job.status).className}>{jobStatusBadge(job.status).label}</span>
        </div>
        <h1 className="page-title">Job 日志</h1>
        <dl className="log-meta">
          <div className="log-meta-item"><dt>UUID</dt><dd><code>{job.jobUuid}</code></dd></div>
          <div className="log-meta-item"><dt>彩种</dt><dd>{job.gameCode ?? '—'}</dd></div>
          <div className="log-meta-item"><dt>batch</dt><dd><code>{job.batchId}</code></dd></div>
          <div className="log-meta-item"><dt>log</dt><dd><code>{job.logPath}</code></dd></div>
        </dl>
      </header>
      <LogStream
        jobUuid={job.jobUuid}
        initialContent={initialContent}
        initialOffset={initialOffset}
        fileExists={fileExists}
      />
    </section>
  );
}