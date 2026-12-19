import { pool } from '../../../../src/lib/db/client';
import Link from 'next/link';
import { queryDatabaseInfo, queryDataStats, type DatabaseInfo } from '../../../lib/admin-data';
import { countJobsByStatus, listRunningJobs, type JobStatusCount } from '../../../../src/lib/jobs/db';
import {
  getAlertsConfig, getLastTriggeredDate, getNotifyConfig, getPollIntervals, getScheduleTime,
  getSmtpConfig, type AlertsConfig, type PollConfig, type ScheduleConfig, type SmtpConfig,
} from '../../../../src/lib/settings';
import type { NotifyConfig } from '../../../../src/lib/notify/types';
import { getSchemaStatus, type SchemaStatus } from '../../../../src/lib/db/schema-version';

export const dynamic = 'force-dynamic';

function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分 ${total % 60} 秒`;
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default async function SystemPage() {
  const start = Date.now();
  let dbOk = true;
  let dbError: string | null = null;
  try {
    await pool.query('SELECT 1', []);
  } catch (err) {
    dbOk = false;
    dbError = err instanceof Error ? err.message : String(err);
  }
  const latencyMs = Date.now() - start;

  const fallbackInfo: DatabaseInfo = { version: '—', schemaName: '—' };
  let info: DatabaseInfo = fallbackInfo;
  let jobCounts: JobStatusCount[] = [];
  let schedule: ScheduleConfig = { fireAt: '22:00' };
  let poll: PollConfig = { logPollMs: 250, heartbeatMs: 15000 };
  let alerts: AlertsConfig = { enabled: false, webhookUrl: null };
  let notify: NotifyConfig = { channels: [] };
  let smtp: SmtpConfig | null = null;
  let lastTriggered: string | null = null;
  let runningJobs: Awaited<ReturnType<typeof listRunningJobs>> = [];
  let stats: Awaited<ReturnType<typeof queryDataStats>> | null = null;
  let schema: SchemaStatus | null = null;

  if (dbOk) {
    [info, jobCounts, schedule, poll, alerts, notify, smtp, lastTriggered, runningJobs, stats, schema] =
      await Promise.all([
        queryDatabaseInfo(pool),
        countJobsByStatus(),
        getScheduleTime(pool),
        getPollIntervals(pool),
        getAlertsConfig(pool),
        getNotifyConfig(pool),
        getSmtpConfig(pool),
        getLastTriggeredDate(pool),
        listRunningJobs(),
        queryDataStats(pool),
        getSchemaStatus(pool),
      ]);
  }

  const totalJobs = jobCounts.reduce((sum, entry) => sum + entry.count, 0);

  return (
    <section>
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">系统状态</h1>
          <p className="page-lede">
            数据库连通性、运行环境与调度配置一览。配置项可在「通知与调度」中修改。
          </p>
        </div>
        <span className={`admin-badge ${dbOk ? 'live' : 'error'}`}>
          {dbOk ? '数据库正常' : '数据库异常'}
        </span>
      </header>

      {dbError && (
        <p className="collect-error" role="alert">数据库连接失败：{dbError}</p>
      )}

      <div className="metric-grid admin-metrics" aria-label="运行状态">
        <div className="metric-card">
          <span className="metric-label">数据库</span>
          <strong className="metric-value metric-value-sm">{dbOk ? `响应 ${latencyMs} ms` : '不可用'}</strong>
          <span className="metric-note">MySQL 连接健康检查</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">MySQL</span>
          <strong className="metric-value metric-value-sm">{info.version}</strong>
          <span className="metric-note">库 {info.schemaName}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">进程运行</span>
          <strong className="metric-value metric-value-sm">{formatUptime(process.uptime())}</strong>
          <span className="metric-note">{process.platform} · Node {process.version}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">任务</span>
          <strong className="metric-value">{totalJobs}</strong>
          <span className="metric-note">{runningJobs.length} 个运行中</span>
        </div>
      </div>

      <div className="system-grid">
        <article className="system-card">
          <h3>调度与通知</h3>
          <dl className="system-list">
            <div><dt>每日采集时间</dt><dd>{schedule.fireAt}</dd></div>
            <div><dt>上次自动触发</dt><dd>{lastTriggered ?? '—'}</dd></div>
            <div><dt>日志轮询间隔</dt><dd>{poll.logPollMs} ms</dd></div>
            <div><dt>心跳间隔</dt><dd>{poll.heartbeatMs} ms</dd></div>
            <div><dt>Webhook 告警</dt><dd>{alerts.enabled ? '已启用' : '未启用'}</dd></div>
            <div><dt>企业微信通道</dt><dd>{notify.channels.length} 个</dd></div>
            <div><dt>SMTP 邮件</dt><dd>{smtp?.enabled ? `已启用 · ${smtp.host || '未配置主机'}` : '未启用'}</dd></div>
          </dl>
        </article>

        <article className="system-card">
          <h3>数据与资源</h3>
          <dl className="system-list">
            <div><dt>彩种</dt><dd>{stats?.gameCount ?? 0}</dd></div>
            <div><dt>开奖期数</dt><dd>{(stats?.drawCount ?? 0).toLocaleString('zh-CN')}</dd></div>
            <div><dt>奖级记录</dt><dd>{(stats?.prizeTierCount ?? 0).toLocaleString('zh-CN')}</dd></div>
            <div><dt>中奖地区</dt><dd>{(stats?.winnerRegionCount ?? 0).toLocaleString('zh-CN')}</dd></div>
            <div><dt>最近开奖</dt><dd>{stats?.latestDrawDate ?? '—'}</dd></div>
            <div><dt>最近采集</dt><dd>{formatDateTime(stats?.latestFetchAt ?? null)}</dd></div>
            <div><dt>内存占用</dt><dd>{formatBytes(process.memoryUsage().rss)}</dd></div>
          </dl>
        </article>

        <article className="system-card">
          <h3>数据库结构版本</h3>
          <dl className="system-list">
            <div>
              <dt>数据库当前版本</dt>
              <dd>{schema?.dbVersion ?? '未记录（老库或刚建）'}</dd>
            </div>
            <div>
              <dt>程序期望版本</dt>
              <dd>{schema?.appVersion ?? '—'}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>
                {schema?.state === 'up-to-date' && '已是最新 ✓'}
                {schema?.state === 'behind' && '数据库比程序旧 —— 重启应用会自动补齐'}
                {schema?.state === 'ahead' && '数据库比程序新 —— 程序可能被回滚了，请确认版本'}
                {schema?.state === 'unrecorded' && '未记录 —— 重启应用会自动建表并记录版本'}
                {!schema && '—'}
              </dd>
            </div>
            <div>
              <dt>已应用版本</dt>
              <dd>{(schema?.applied ?? []).join('、') || '—'}</dd>
            </div>
          </dl>
          <p className="muted" style={{ marginTop: 10 }}>
            每次启动应用都会自动补齐结构（<strong>建表 / 加列 / 加索引</strong>，全幂等），
            并在这里记账 —— 不用手工跑迁移。
            <br />
            ⚠ <strong>改列类型 / 改列名 / 删列不在自动迁移范围内</strong>：
            这类变更要手工 <code>ALTER TABLE</code>，改完把
            <code>APP_SCHEMA_VERSION</code> 抬上去，否则这里会显示「已是最新」，
            而实际结构是旧的。
          </p>
        </article>
      </div>

      <div className="section-heading">
        <div>
          <h2>运行中的任务</h2>
          <p>仅展示状态为运行中的采集进程</p>
        </div>
      </div>
      {runningJobs.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">当前没有运行中的任务</strong>
          <span className="empty-text">启动采集后，可在这里查看进程与日志入口。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws">
            <thead>
              <tr>
                <th>任务编号</th>
                <th>彩种</th>
                <th>PID</th>
                <th>开始时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {runningJobs.map((job) => (
                <tr key={job.jobUuid}>
                  <td><code>{job.jobUuid.slice(0, 8)}</code></td>
                  <td>{job.gameCode}</td>
                  <td className="num">{job.pid ?? '—'}</td>
                  <td>{formatDateTime(job.startedAt)}</td>
                  <td>
                    <Link className="btn btn-collect" href={`/admin/logs/${encodeURIComponent(job.jobUuid)}`}>日志</Link>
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
