import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { open, stat } from 'node:fs/promises';
import { getJob } from '../../../../src/lib/jobs/db';
import { jobStatusBadge } from '../../../../src/lib/jobs/status';
import { getActiveSession } from '../../../../src/lib/auth/session';
import { LogStream } from './LogStream';

export const dynamic = 'force-dynamic';

/**
 * 首屏最多带多少字节日志给客户端组件。
 *
 * 日志是**整个文件**读进来再序列化成 props 的 —— 全量回补 3.8 万期的任务日志
 * 有几十 MB，一次请求就能把 Node 内存和 HTML 响应一起撑爆。这里只读文件末尾
 * 200 KB（与训练日志页 MAX_LOG_BYTES 同一口径），实时流仍从文件末尾继续。
 */
const MAX_INITIAL_LOG_BYTES = 200 * 1024;

/** 读文件末尾最多 MAX_INITIAL_LOG_BYTES 字节；被截断时丢掉开头的半行。 */
async function readLogTail(
  logPath: string,
  size: number,
): Promise<{ text: string; truncated: boolean }> {
  const start = Math.max(0, size - MAX_INITIAL_LOG_BYTES);
  const length = size - start;
  const handle = await open(logPath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      // 从文件中间开始读：第一行可能只剩半截（也可能切开了多字节字符），丢掉。
      const firstNewline = text.indexOf('\n');
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : '';
    }
    return { text, truncated: start > 0 };
  } finally {
    await handle.close();
  }
}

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
  const job = await getJob(jobUuid);
  if (!job) notFound();

  let initialContent = '';
  let initialOffset = 0;
  let fileExists = false;
  let truncated = false;
  try {
    const info = await stat(job.logPath);
    initialOffset = info.size;
    if (initialOffset > 0) {
      const tail = await readLogTail(job.logPath, info.size);
      initialContent = tail.text;
      truncated = tail.truncated;
      fileExists = true;
    }
  } catch {
    fileExists = false;
  }

  return (
    <section className="admin-main log-page">
      <header className="log-header">
        <div className="log-topline">
          <Link href="/admin" className="btn btn-collect">← 返回控制台</Link>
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
        truncated={truncated}
      />
    </section>
  );
}