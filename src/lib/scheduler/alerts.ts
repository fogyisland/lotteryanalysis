import type { Db } from '../db/client';
import { getAlertsConfig } from '../settings';

export type AlertEvent = 'job_failed' | 'watchdog' | 'schedule_failed' | 'zero_new_draws' | 'test';

export interface AlertPayload {
  source: 'lottery';
  event: AlertEvent;
  ts: string;
  data: Record<string, unknown>;
}

export async function fireWebhook(db: Db, payload: AlertPayload): Promise<void> {
  const cfg = await getAlertsConfig(db);
  if (!cfg.enabled || !cfg.webhookUrl) return;
  try {
    await fetch(cfg.webhookUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (e) {
    console.error('[alert] webhook failed:', cfg.webhookUrl, e);
  }
}