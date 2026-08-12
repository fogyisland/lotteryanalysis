import { notFound, redirect } from 'next/navigation';
import { readFile, stat } from 'node:fs/promises';
import { openDb, DEFAULT_DB_PATH } from '../../../../src/lib/db/client';
import { getJob } from '../../../../src/lib/jobs/db';
import { getSession } from '../../../../src/lib/auth/session';
import { LogStream } from './LogStream';

export default async function LogPage({
  params,
}: {
  params: Promise<{ jobUuid: string }>;
}): Promise<React.ReactNode> {
  const session = await getSession();
  if (!session) {
    redirect('/admin/login');
  }

  const { jobUuid } = await params;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  let job;
  try {
    job = getJob(db, jobUuid);
  } finally {
    db.close();
  }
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
    <section className="admin-main">
      <header className="log-header">
        <a href="/admin" className="btn btn-collect">← 返回 Dashboard</a>
        <h1>Job 日志</h1>
        <dl className="log-meta">
          <dt>UUID</dt><dd><code>{job.jobUuid}</code></dd>
          <dt>彩种</dt><dd>{job.gameCode ?? '—'}</dd>
          <dt>状态</dt><dd>{job.status}</dd>
          <dt>batch</dt><dd><code>{job.batchId}</code></dd>
          <dt>log</dt><dd><code>{job.logPath}</code></dd>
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