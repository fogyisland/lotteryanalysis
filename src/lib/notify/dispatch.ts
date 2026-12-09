// 通知分发：按事件订阅把 AlertPayload 推送到匹配的企业微信群机器人频道。
//
// 契约与 fireWebhook 一致：永不抛异常（单个频道失败只 console.error），
// 因为所有调用点（调度 tick、采集 CLI、server action）都不允许被通知拖垮。

import type { Db } from '../db/client';
import { getNotifyConfig, getSmtpConfig } from '../settings';
import type { AlertPayload, NotifyEvent } from './types';
import { renderNotifyMessage } from './message';
import { sendWecom } from './wecom';
import { sendAlertEmail, sendEmail } from './email';

/** 推送到所有订阅了该事件的启用频道。无匹配频道时静默返回。 */
export async function dispatchWecom(db: Db, payload: AlertPayload): Promise<void> {
  const cfg = await getNotifyConfig(db);
  const targets = cfg.channels.filter(
    (c) => c.enabled && c.events.includes(payload.event),
  );
  if (targets.length === 0) return;

  const { title, content } = renderNotifyMessage(payload);
  const results = await Promise.allSettled(
    targets.map((c) => sendWecom(c.webhookUrl, title, content)),
  );
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const channel = targets[i]!;
    if (r.status === 'fulfilled' && !r.value.ok) {
      console.error(`[notify] wecom channel "${channel.name}" failed:`, r.value.error);
    } else if (r.status === 'rejected') {
      console.error(`[notify] wecom channel "${channel.name}" failed:`, r.reason);
    }
  }
}

/**
 * 是否存在订阅了该事件的启用通道（企业微信或邮件）——
 * 用于在昂贵计算（如预测）前短路。
 */
export async function hasSubscribers(db: Db, event: NotifyEvent): Promise<boolean> {
  const [notify, smtp] = await Promise.all([
    getNotifyConfig(db),
    getSmtpConfig(db),
  ]);
  return notify.channels.some((c) => c.enabled && c.events.includes(event))
    || (smtp.enabled && smtp.events.includes(event));
}

/** 邮件通道：向订阅了该事件的收件人发送通知。 */
export async function dispatchEmail(db: Db, payload: AlertPayload): Promise<void> {
  const cfg = await getSmtpConfig(db);
  if (!cfg.enabled || !cfg.events.includes(payload.event)) return;
  const result = await sendAlertEmail(cfg, payload);
  if (!result.ok) console.error('[notify] email failed:', result.error);
}

/** 自定义推送（manual 事件）：title/content 由调用方提供。返回发送结果摘要。 */
export async function notifyManual(
  db: Db,
  title: string,
  content: string,
  channelId?: string,
): Promise<{ sent: number; failed: number }> {
  const [cfg, smtp] = await Promise.all([
    getNotifyConfig(db),
    getSmtpConfig(db),
  ]);
  const targets = cfg.channels.filter(
    (c) => c.enabled && (channelId ? c.id === channelId : c.events.includes('manual')),
  );
  let sent = 0;
  let failed = 0;
  const results = await Promise.allSettled(
    targets.map((c) => sendWecom(c.webhookUrl, title, content)),
  );
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    if (r.status === 'fulfilled' && r.value.ok) {
      sent++;
    } else {
      failed++;
      const reason = r.status === 'fulfilled' ? r.value.error : r.reason;
      console.error(`[notify] wecom channel "${targets[i]!.name}" failed:`, reason);
    }
  }

  // 邮件通道（手动推送也属于 manual 事件）
  if (!channelId && smtp.enabled && smtp.events.includes('manual')) {
    const r = await sendEmail(smtp, title, content);
    if (r.ok) sent++;
    else {
      failed++;
      console.error('[notify] email manual failed:', r.error);
    }
  }

  return { sent, failed };
}
