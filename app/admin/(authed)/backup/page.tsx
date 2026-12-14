import { pool } from '../../../../src/lib/db/client';
import { getBackupStats } from '../../../../src/lib/backup/export';
import { listBackupArchives } from '../../../../src/lib/backup/scheduled';
import { getBackupConfig, getLastBackupDate } from '../../../../src/lib/settings';
import { BackupPanel } from '../../BackupPanel';

export const dynamic = 'force-dynamic';

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN');
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default async function BackupPage() {
  const [stats, archives, backupConfig, lastBackup] = await Promise.all([
    getBackupStats(pool),
    listBackupArchives(),
    getBackupConfig(pool),
    getLastBackupDate(pool),
  ]);

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">数据维护</span>
          <h1 className="page-title">备份与迁移</h1>
          <p className="page-lede">
            导出全库数据为 ZIP 备份，或从其他部署的备份中导入历史开奖。
            导入只补齐缺失期号，已有数据不会被覆盖。
          </p>
        </div>
        <span className={`admin-badge ${stats.drawCount > 0 ? 'live' : ''}`}>
          {stats.drawCount > 0 ? '数据已就绪' : '等待导入或采集'}
        </span>
      </header>

      <div className="metric-grid admin-metrics" aria-label="数据概况">
        <div className="metric-card">
          <span className="metric-label">彩种</span>
          <strong className="metric-value">{formatCount(stats.gameCount)}</strong>
          <span className="metric-note">已登记数据源</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">开奖期数</span>
          <strong className="metric-value">{formatCount(stats.drawCount)}</strong>
          <span className="metric-note">全库累计</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">奖级记录</span>
          <strong className="metric-value">{formatCount(stats.prizeTierCount)}</strong>
          <span className="metric-note">随开奖期号导入</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">最近采集</span>
          <strong className="metric-value metric-value-sm">{formatDate(stats.latestFetchAt)}</strong>
          <span className="metric-note">按 fetched_at 统计</span>
        </div>
      </div>

      <BackupPanel />

      <div className="section-heading">
        <div>
          <h2>服务端备份归档</h2>
          <p>
            {backupConfig.enabled
              ? `定时备份已启用：每日 ${backupConfig.fireAt}，保留最近 ${backupConfig.keep} 份`
              : '定时备份未启用，可在「通知与调度」中开启；也可在上方直接生成。'}
            {lastBackup ? ` · 最近备份 ${lastBackup}` : ''}
          </p>
        </div>
      </div>
      {archives.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有服务端备份归档</strong>
          <span className="empty-text">
            在「通知与调度」中开启定时备份，或点击「立即生成备份」后刷新本页。
          </span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws admin-backup-table">
            <thead>
              <tr>
                <th>归档文件</th>
                <th className="num">大小</th>
                <th>生成时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {archives.map((archive) => (
                <tr key={archive.name}>
                  <td><code>{archive.name}</code></td>
                  <td className="num">{formatBytes(archive.size)}</td>
                  <td>{formatDate(archive.modifiedAt)}</td>
                  <td>
                    <a
                      className="btn btn-collect"
                      href={`/api/admin/backup/archive?name=${encodeURIComponent(archive.name)}`}
                      download
                    >
                      下载
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
