import { notFound } from 'next/navigation';
import Link from 'next/link';
import { readFile, stat } from 'node:fs/promises';
import { getTrainJob, stderrLogPath } from '../../../../../src/lib/train/db';
import { jobDuration } from '../../../../../src/lib/jobs/status';
import { trainStatusBadge } from '../status';
import { AutoRefresh } from './AutoRefresh';

export const dynamic = 'force-dynamic';

const MAX_LOG_BYTES = 200 * 1024;

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

interface LogSnapshot {
  text: string;
  truncated: boolean;
  exists: boolean;
  size: number;
}

async function readLogSnapshot(logPath: string): Promise<LogSnapshot> {
  try {
    const info = await stat(logPath);
    if (info.size === 0) {
      return { text: '', truncated: false, exists: true, size: 0 };
    }
    const buffer = await readFile(logPath);
    if (buffer.length <= MAX_LOG_BYTES) {
      return { text: buffer.toString('utf8'), truncated: false, exists: true, size: info.size };
    }
    return {
      text: buffer.subarray(buffer.length - MAX_LOG_BYTES).toString('utf8'),
      truncated: true,
      exists: true,
      size: info.size,
    };
  } catch {
    return { text: '', truncated: false, exists: false, size: 0 };
  }
}

export default async function TrainLogPage({
  params,
}: {
  params: Promise<{ jobUuid: string }>;
}): Promise<React.ReactNode> {
  const { jobUuid } = await params;
  const job = await getTrainJob(jobUuid);
  if (!job) notFound();

  const badge = trainStatusBadge(job.status);
  const isActive = job.status === 'running' || job.status === 'pending';
  const log = await readLogSnapshot(job.logPath);
  // 主日志为空时退回 stderr 副本：脚本在装 tee 之前就崩掉（tsx 没装 /
  // 模块解析失败）时，报错只会出现在这里，页面上必须能看见。
  const stderrLog = log.size === 0 ? await readLogSnapshot(stderrLogPath(job.logPath)) : null;
  const shown = stderrLog && stderrLog.size > 0 ? stderrLog : log;

  return (
    <section className="admin-main log-page">
      <header className="log-header">
        <div className="log-topline">
          <Link href="/admin/train" className="btn btn-collect">← 返回模型训练</Link>
          <span className={badge.className}>{badge.label}</span>
        </div>
        <h1 className="page-title">训练日志</h1>
        <dl className="log-meta">
          <div className="log-meta-item"><dt>UUID</dt><dd><code>{job.jobUuid}</code></dd></div>
          <div className="log-meta-item"><dt>彩种</dt><dd>{job.gameCode}</dd></div>
          <div className="log-meta-item"><dt>轮数</dt><dd>{job.options.epochs ?? '默认'}</dd></div>
          <div className="log-meta-item">
            <dt>载入期数</dt>
            <dd>{job.trainDraws !== null ? job.trainDraws.toLocaleString('zh-CN') : '—'}</dd>
          </div>
          <div className="log-meta-item">
            <dt>最终损失</dt>
            <dd>{job.finalLoss !== null ? job.finalLoss.toFixed(4) : '—'}</dd>
          </div>
          <div className="log-meta-item">
            <dt>数据快照</dt>
            <dd>{job.dataSnapshot ?? '—'}</dd>
          </div>
          <div className="log-meta-item">
            <dt>模型版本</dt>
            <dd>{job.artifactVersion ?? '—'}</dd>
          </div>
          <div className="log-meta-item"><dt>PID</dt><dd>{job.pid ?? '—'}</dd></div>
          <div className="log-meta-item"><dt>开始</dt><dd>{formatDateTime(job.startedAt)}</dd></div>
          <div className="log-meta-item"><dt>耗时</dt><dd>{jobDuration(job.startedAt, job.finishedAt)}</dd></div>
          <div className="log-meta-item"><dt>退出码</dt><dd>{job.exitCode ?? '—'}</dd></div>
          <div className="log-meta-item"><dt>日志</dt><dd><code>{job.logPath}</code></dd></div>
        </dl>
        {job.error && <p className="collect-error">错误：{job.error}</p>}
      </header>

      <AutoRefresh enabled={isActive} />

      {!shown.exists ? (
        <div className="empty">
          <strong className="empty-title">日志文件尚不存在</strong>
          <span className="empty-text">
            任务刚启动时日志可能还未写入；运行中的任务会自动刷新。
          </span>
        </div>
      ) : shown.size === 0 ? (
        <div className="empty">
          <strong className="empty-title">日志为空</strong>
          <span className="empty-text">
            训练进程还没有输出内容。进程若已退出，上方的「错误」与「退出码」就是全部线索。
          </span>
        </div>
      ) : (
        <section className="admin-log-viewer" aria-labelledby="train-log-heading">
          <div className="section-heading">
            <div>
              <h2 id="train-log-heading">
                {job.gameCode} / {shown === stderrLog ? '进程 stderr（启动阶段报错）' : '训练输出'}
              </h2>
              <p>
                {shown === stderrLog
                  ? '主日志为空，这里显示的是子进程 stderr 副本（通常是脚本启动阶段的报错）。'
                  : (shown.truncated ? '文件较大，仅显示最后 200 KB。' : '完整日志。')}
                {isActive ? ' 训练进行中，每 3 秒刷新。' : ''}
              </p>
            </div>
          </div>
          <pre className="admin-log-content">{shown.text}</pre>
        </section>
      )}
    </section>
  );
}
