import { pool } from '../../../../src/lib/db/client';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals, getNotifyConfig, getSmtpConfig,
  getCollectConfig, getRetentionConfig, getBackupConfig, getLastBackupDate, getCpuConfig,
  getProxyConfig,
} from '../../../../src/lib/settings';
import { SettingsForm } from './SettingsForm';
import { RunNowButton } from './RunNowButton';
import { TestAlertButton } from './TestAlertButton';
import { WecomChannels } from './WecomChannels';
import { SmtpConfigPanel } from './SmtpConfigPanel';
import { AutomationPanels } from './AutomationPanels';

export default async function SettingsPage() {
  const [sched, alerts, poll, notify, smtp, collect, proxy, retention, backup, lastBackup, cpu] = await Promise.all([
    getScheduleTime(pool),
    getAlertsConfig(pool),
    getPollIntervals(pool),
    getNotifyConfig(pool),
    getSmtpConfig(pool),
    getCollectConfig(pool),
    getProxyConfig(pool),
    getRetentionConfig(pool),
    getBackupConfig(pool),
    getLastBackupDate(pool),
    getCpuConfig(pool),
  ]);

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">通知与自动化</span>
          <h2 className="page-title">设置</h2>
          <p className="page-lede">
            配置采集调度、采集范围、保留策略与备份计划，并管理告警与邮件通知。保存后立即生效。
          </p>
        </div>
      </header>

      <div className="section-heading">
        <div>
          <h2>采集调度与报警</h2>
          <p>每日自动采集时间、通用 Webhook 与轮询间隔</p>
        </div>
      </div>
      <SettingsForm defaults={{ ...sched, ...alerts, ...poll }} />

      <div className="section-heading">
        <div>
          <h2>采集范围、保留与备份</h2>
          <p>控制每次抓取期数，以及登录记录、日志与任务的清理和定时备份</p>
        </div>
      </div>
      <AutomationPanels collect={collect} proxy={proxy} retention={retention} backup={backup} cpu={cpu} />
      {lastBackup && (
        <p className="admin-hint-note">
          <span aria-hidden="true">ⓘ</span>
          最近一次定时备份日期：{lastBackup}
        </p>
      )}

      <div className="section-heading">
        <div>
          <h2>通知通道</h2>
          <p>企业微信群机器人与 SMTP 邮件，可按事件订阅</p>
        </div>
      </div>
      <WecomChannels defaults={notify.channels} />
      <SmtpConfigPanel defaults={smtp} />

      <div className="section-heading">
        <div>
          <h2>手动操作</h2>
          <p>需要时立即运行采集，或验证默认通知通道</p>
        </div>
      </div>
      <section className="manual-panel">
        <div>
          <h3>立即执行</h3>
          <p className="muted">手动触发一次全彩种采集，或发送一条测试通知。</p>
        </div>
        <div className="settings-actions">
          <RunNowButton />
          <TestAlertButton />
        </div>
      </section>
    </section>
  );
}
