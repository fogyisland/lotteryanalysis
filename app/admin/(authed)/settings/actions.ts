'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '../../../../src/lib/auth/session';
import { pool } from '../../../../src/lib/db/client';
import {
  getAlertsConfig, getScheduleTime, getPollIntervals,
  writeSetting,
} from '../../../../src/lib/settings';
import { runScheduledCollect } from '../../../../src/lib/scheduler/run-scheduled';
import { fireWebhook } from '../../../../src/lib/scheduler/alerts';
import { JobRunningError } from '../../../../src/lib/jobs/runner';
import type {
  SaveResult, RunNowResult, TestAlertResult,
} from './action-types';

export async function saveSettingsAction(formData: FormData): Promise<SaveResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const fireAt = String(formData.get('fireAt') ?? '');
  if (!/^\d{2}:\d{2}$/.test(fireAt)) return { ok: false, error: 'invalid_fire_at' };
  const [hhS, mmS] = fireAt.split(':');
  const hh = Number(hhS), mm = Number(mmS);
  if (hh > 23 || mm > 59) return { ok: false, error: 'invalid_fire_at' };

  const enabled = formData.get('enabled') === 'on';
  const webhookUrlRaw = String(formData.get('webhookUrl') ?? '').trim();
  let webhookUrl: string | null = null;
  if (webhookUrlRaw.length > 0) {
    if (!/^https?:\/\//.test(webhookUrlRaw)) return { ok: false, error: 'invalid_webhook_url' };
    webhookUrl = webhookUrlRaw;
  }

  const logPollMs = Number(formData.get('logPollMs'));
  const heartbeatMs = Number(formData.get('heartbeatMs'));
  if (!Number.isInteger(logPollMs) || logPollMs < 50 || logPollMs > 60_000
   || !Number.isInteger(heartbeatMs) || heartbeatMs < 50 || heartbeatMs > 60_000) {
    return { ok: false, error: 'invalid_interval' };
  }

  try {
    await Promise.all([
      writeSetting(pool, 'schedule', { fireAt }),
      writeSetting(pool, 'alerts', { enabled, webhookUrl }),
      writeSetting(pool, 'poll', { logPollMs, heartbeatMs }),
    ]);
    revalidatePath('/admin/settings');
    return { ok: true };
  } catch (e) {
    console.error('[settings] save failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function runNowAction(): Promise<RunNowResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  try {
    const r = await runScheduledCollect(pool, { triggerUserId: session.userId });
    return { ok: true, jobUuids: r.jobUuids };
  } catch (e) {
    if (e instanceof JobRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: e.existingJobUuid };
    }
    console.error('[settings] runNow failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function sendTestAlertAction(): Promise<TestAlertResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  try {
    const cfg = await getAlertsConfig(pool);
    if (!cfg.webhookUrl) return { ok: false, error: 'no_webhook_url' };
    await fireWebhook(pool, {
      source: 'lottery',
      event: 'test',
      ts: new Date().toISOString(),
      data: { message: '这是一条测试报警消息', email: session.email },
    });
    return { ok: true };
  } catch (e) {
    console.error('[settings] testAlert failed:', e);
    return { ok: false, error: 'unknown' };
  }
}
