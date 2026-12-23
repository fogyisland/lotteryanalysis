import type { Db } from '../db/client';
import { getAlertsConfig } from '../settings';
import { dispatchWecom, dispatchEmail } from '../notify/dispatch';
import { fetchExternal, describeFetchError } from '../http';
import type { AlertEvent, AlertPayload, NotifyEvent } from '../notify/types';

// 类型已迁移到 src/lib/notify/types.ts；这里再导出保持旧 import 路径兼容。
export type { AlertEvent, AlertPayload };
export type { NotifyEvent };

/**
 * 报警出口：同时走两个通道——
 * 1. 旧的通用 webhook（原样 POST AlertPayload JSON，兼容既有消费方）；
 * 2. 企业微信群机器人（按 notify 配置的频道订阅扇出，中文可读消息）。
 *
 * 两个通道都启用与否互不影响；任何失败都不抛（只 console.error）。
 */
export async function fireWebhook(db: Db, payload: AlertPayload): Promise<void> {
  const cfg = await getAlertsConfig(db);
  if (cfg.enabled && cfg.webhookUrl) {
    try {
      // 走不走代理由「代理范围」里的「通用告警 webhook」决定（默认不走）。
      await fetchExternal(cfg.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000),
      }, 'alerts');
    } catch (e) {
      console.error('[alert] webhook failed:', cfg.webhookUrl, describeFetchError(e));
    }
  }
  try {
    await dispatchWecom(db, payload);
  } catch (e) {
    console.error('[alert] wecom dispatch failed:', e);
  }
  try {
    await dispatchEmail(db, payload);
  } catch (e) {
    console.error('[alert] email dispatch failed:', e);
  }
}
