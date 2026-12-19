import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getActiveSession } from '../../../src/lib/auth/session';
import { listLogFiles, readLogFile } from '../../../src/lib/jobs/log-files';

export const dynamic = 'force-dynamic';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

interface LogsPageProps {
  searchParams: Promise<{ game?: string; name?: string }>;
}

export default async function LogsPage({ searchParams }: LogsPageProps) {
  // 这两页不在 (authed) 路由组里（它们下面还挂着 SSE 的 route handler），
  // 所以不能被那个 layout 的守卫覆盖 —— 必须自己校验「强制下线」版本号。
  // 早先只调 getSession()：管理员点了「强制下线」之后，只要不退出登录，
  // 仍能在这里浏览全部采集日志，直到 7 天的 cookie 到期。
  const session = await getActiveSession();
  if (!session) redirect('/admin/login');

  const params = await searchParams;
  const game = params.game?.trim() || '';
  const name = params.name?.trim() || '';
  const files = listLogFiles();
  const content = game && name ? readLogFile(game, name) : null;

  return (
    <section className="log-page">
      <header className="log-header">
        <div className="log-topline">
          <Link href="/admin/jobs" className="btn btn-collect">← 返回任务中心</Link>
        </div>
        <h1 className="page-title">采集日志</h1>
        <p className="page-lede">
          浏览 <code>data/raw/&lt;彩种&gt;/.log</code> 下的采集日志。超过 2 MB 的文件不支持在线查看，
          可下载后用本地编辑器打开。
        </p>
      </header>

      {files.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有日志文件</strong>
          <span className="empty-text">启动一次采集后，任务日志会写入这里。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws admin-logs-table">
            <thead>
              <tr>
                <th>彩种</th>
                <th>文件</th>
                <th className="num">大小</th>
                <th>修改时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => {
                const href = `/admin/logs?game=${encodeURIComponent(file.gameCode)}&name=${encodeURIComponent(file.name)}`;
                return (
                  <tr key={`${file.gameCode}/${file.name}`}>
                    <td><strong>{file.gameCode}</strong></td>
                    <td><code>{file.name}</code></td>
                    <td className="num">{formatBytes(file.size)}</td>
                    <td>{formatDateTime(file.modifiedAt)}</td>
                    <td>
                      <span className="row-actions">
                        <Link className="btn btn-collect" href={href}>查看</Link>
                        <a
                          className="btn"
                          href={`/api/admin/logs/download?game=${encodeURIComponent(file.gameCode)}&name=${encodeURIComponent(file.name)}`}
                          download
                        >下载</a>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {game && name && (
        <section className="admin-log-viewer" aria-labelledby="log-viewer-heading">
          <div className="section-heading">
            <div>
              <h2 id="log-viewer-heading">{game} / {name}</h2>
              <p>只读预览，最多显示 2 MB 内容</p>
            </div>
            <Link className="btn" href="/admin/logs">关闭预览</Link>
          </div>
          {content === null ? (
            <div className="empty">
              <strong className="empty-title">无法读取该日志</strong>
              <span className="empty-text">文件名不合法、文件已删除或不是有效的日志文件。</span>
            </div>
          ) : (
            <pre className="admin-log-content">{content}</pre>
          )}
        </section>
      )}
    </section>
  );
}
