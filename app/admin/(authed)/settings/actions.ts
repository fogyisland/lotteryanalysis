'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminAction } from '../../../../src/lib/auth/admin-action';
import { pool } from '../../../../src/lib/db/client';
import {
  getAlertsConfig, getNotifyConfig, getSmtpConfig,
  getRetentionConfig, getCollectConfig, getProxyConfig, writeSetting,
} from '../../../../src/lib/settings';
import { runScheduledCollect } from '../../../../src/lib/scheduler/run-scheduled';
import { fireWebhook } from '../../../../src/lib/scheduler/alerts';
import { sendWecom } from '../../../../src/lib/notify/wecom';
import { sendEmail } from '../../../../src/lib/notify/email';
import { JobRunningError } from '../../../../src/lib/jobs/runner';
import { deleteFinishedJobs } from '../../../../src/lib/jobs/db';
import { deleteOldLogFiles } from '../../../../src/lib/jobs/log-files';
import { deleteOldLoginAttempts } from '../../../../src/lib/auth/login-attempts';
import { createBackupArchive } from '../../../../src/lib/backup/scheduled';
import { writeAudit } from '../../../../src/lib/audit';
import { NOTIFY_EVENTS } from '../../../../src/lib/notify/types';
import type { WecomChannel, NotifyEvent } from '../../../../src/lib/notify/types';
import type {
  BackupScheduleConfig, CollectConfig, RetentionConfig, SmtpConfig,
} from '../../../../src/lib/settings';
import {
  fetchJson, setFetchProxy, getFetchProxy, closeFetchProxy, setProxyScopes, getProxyScopes,
  describeFetchError, isProxyAuthFailure,
} from '../../../../src/lib/http';
import {
  normalizeProxyUrl, maskProxyUrl, normalizeProxyScopes,
  splitProxyCredentials, buildProxyUrl,
} from '../../../../src/lib/proxy';
import type {
  SaveResult, RunNowResult, TestAlertResult,
  WecomSaveResult, WecomTestResult, SmtpSaveResult, SmtpTestResult,
  RangeSaveResult, RetentionSaveResult, BackupSaveResult, CleanupResult, BackupNowResult,
  ProxySaveResult, ProxyTestResult,
} from './action-types';

export async function saveSettingsAction(formData: FormData): Promise<SaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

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
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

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
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

  try {
    const cfg = await getAlertsConfig(pool);
    const notify = await getNotifyConfig(pool);
    const hasWecomTest = notify.channels.some((c) => c.enabled && c.events.includes('test'));
    if (!cfg.webhookUrl && !hasWecomTest) return { ok: false, error: 'no_webhook_url' };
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

const MAX_WECOM_CHANNELS = 10;

export async function saveWecomChannelsAction(raw: string): Promise<WecomSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid_payload' };
  }
  if (!Array.isArray(parsed)) return { ok: false, error: 'invalid_payload' };
  if (parsed.length > MAX_WECOM_CHANNELS) return { ok: false, error: 'too_many_channels' };

  const channels: WecomChannel[] = [];
  const seenIds = new Set<string>();
  for (const item of parsed) {
    const c = item as Partial<WecomChannel>;
    if (typeof c.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(c.id) || seenIds.has(c.id)) {
      return { ok: false, error: 'invalid_channel' };
    }
    seenIds.add(c.id);
    if (typeof c.name !== 'string' || c.name.trim().length === 0 || c.name.length > 64) {
      return { ok: false, error: 'invalid_channel' };
    }
    if (typeof c.webhookUrl !== 'string' || !/^https?:\/\//.test(c.webhookUrl)) {
      return { ok: false, error: 'invalid_channel' };
    }
    if (typeof c.enabled !== 'boolean') return { ok: false, error: 'invalid_channel' };
    if (!Array.isArray(c.events)
      || c.events.some((e) => !NOTIFY_EVENTS.includes(e as NotifyEvent))) {
      return { ok: false, error: 'invalid_channel' };
    }
    channels.push({
      id: c.id,
      name: c.name.trim(),
      webhookUrl: c.webhookUrl,
      enabled: c.enabled,
      events: [...new Set(c.events as NotifyEvent[])],
    });
  }

  try {
    await writeSetting(pool, 'notify', { channels });
    revalidatePath('/admin/settings');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveWecomChannels failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function sendWecomChannelTestAction(channelId: string): Promise<WecomTestResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

  try {
    const cfg = await getNotifyConfig(pool);
    const channel = cfg.channels.find((c) => c.id === channelId);
    if (!channel) return { ok: false, error: 'no_channel' };
    const r = await sendWecom(
      channel.webhookUrl,
      '测试消息',
      `来自管理后台的测试消息（频道：${channel.name}）\n发送人：${session.email}`,
    );
    return r.ok ? { ok: true } : { ok: false, error: 'send_failed' };
  } catch (e) {
    console.error('[settings] wecom channel test failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/** 保存邮件通道配置；密码留空表示沿用已保存的密码。 */
export async function saveSmtpConfigAction(raw: string): Promise<SmtpSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;

  let parsed: Partial<SmtpConfig>;
  try {
    parsed = JSON.parse(raw) as Partial<SmtpConfig>;
  } catch {
    return { ok: false, error: 'invalid_payload' };
  }
  if (typeof parsed.enabled !== 'boolean'
    || typeof parsed.host !== 'string'
    || !Number.isInteger(parsed.port) || (parsed.port! < 1 || parsed.port! > 65535)
    || typeof parsed.secure !== 'boolean'
    || typeof parsed.user !== 'string'
    || typeof parsed.pass !== 'string'
    || typeof parsed.from !== 'string'
    || !Array.isArray(parsed.to)
    || !Array.isArray(parsed.events)
    || parsed.events.some((e) => !NOTIFY_EVENTS.includes(e as NotifyEvent))) {
    return { ok: false, error: 'invalid_channel' };
  }

  try {
    const previous = await getSmtpConfig(pool);
    const cfg: SmtpConfig = {
      enabled: parsed.enabled,
      host: parsed.host.trim(),
      port: parsed.port!,
      secure: parsed.secure,
      user: parsed.user.trim(),
      // 密码留空 → 保留旧密码（避免 UI 回显）
      pass: parsed.pass.length > 0 ? parsed.pass : previous.pass,
      from: parsed.from.trim(),
      to: parsed.to.map((x) => String(x).trim()).filter(Boolean),
      events: [...new Set(parsed.events as NotifyEvent[])],
      // 必须显式 true 才放宽证书校验；老配置里没有这个键 = 校验证书。
      allowSelfSigned: parsed.allowSelfSigned === true,
    };
    await writeSetting(pool, 'smtp', cfg);
    revalidatePath('/admin/settings');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveSmtpConfig failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function sendSmtpTestAction(): Promise<SmtpTestResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  const { session } = guard;
  try {
    const cfg = await getSmtpConfig(pool);
    if (!cfg.enabled || !cfg.host || cfg.to.length === 0) {
      return { ok: false, error: 'not_configured' };
    }
    const r = await sendEmail(cfg, '测试邮件', `这是一封来自洛书数洛的测试邮件。\n操作人：${session.email}`);
    return r.ok ? { ok: true } : { ok: false, error: 'send_failed' };
  } catch (e) {
    console.error('[settings] smtp test failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

function isValidClock(value: string): boolean {
  return /^\d{2}:\d{2}$/.test(value)
    && Number(value.slice(0, 2)) <= 23
    && Number(value.slice(3, 5)) <= 59;
}

/**
 * 采集范围：每个彩种每次抓取的最近期数。写入后由任务执行器读取。
 *
 * 只收期数 —— 抓取代理在同一份配置里，但由另一个 action 单独保存
 * （见 saveFetchProxyAction），两者互不覆盖。
 */
export async function saveCollectRangeAction(input: { recentDraws: number }): Promise<RangeSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (!Number.isInteger(input.recentDraws) || input.recentDraws < 1 || input.recentDraws > 100) {
    return { ok: false, error: 'invalid_range' };
  }

  try {
    // 采集配置只有一个键（recentDraws），代理是**另一个键**（proxy）——
    // 两者互不影响，各自保存。
    await writeSetting(pool, 'collect', { recentDraws: input.recentDraws });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'settings.save',
      targetType: 'settings',
      targetId: 'collect',
      detail: `采集范围：最近 ${input.recentDraws} 期`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    revalidatePath('/admin/system');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveCollectRange failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 保存抓取代理（地址 + 认证信息 + 哪些出站请求走代理）。
 *
 * 为什么单独一个 action：代理与采集期数是两回事，独立保存互不覆盖。
 *
 * 认证信息是**分开**传的（用户名 / 密码两个框）：代理服务商就是这么给的
 * （主机、端口、用户名、密码四项），让人自己拼 URL 太容易出错。
 * 密码不回显 —— 留空表示「沿用已保存的密码」。
 */
export async function saveFetchProxyAction(input: {
  proxy: string;
  username: string;
  password: string;
  scopes: string[];
}): Promise<ProxySaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  // ⚠ 地址校验会**抛错**（格式不对、协议不支持）—— 必须在 try 外面接住，
  // 否则 server action 直接抛 → 客户端拿到的是错误页，而不是那句人话
  // （invalid_proxy 这个错误码以前从来没被 return 过，等于死代码）。
  let base: string | null;
  try {
    base = normalizeProxyUrl(input.proxy);
  } catch (error) {
    console.error('[settings] 代理地址不合法：', error);
    return { ok: false, error: 'invalid_proxy' };
  }

  const username = String(input.username ?? '').trim();
  const password = await resolveProxyPassword(username, String(input.password ?? ''));
  const proxy = username ? buildProxyUrl(base ?? '', username, password) : base;
  const scopes = normalizeProxyScopes(input.scopes);

  try {
    await writeSetting(pool, 'proxy', { url: proxy, scopes });
    // 立刻生效：不用重启服务，通知类的出站请求马上就能用上新代理。
    setFetchProxy(proxy);
    setProxyScopes(scopes);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'settings.save',
      targetType: 'settings',
      targetId: 'proxy',
      detail: `代理：${maskProxyUrl(proxy)}，范围：${scopes.join('、') || '（无）'}`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    revalidatePath('/admin/system');
    // ⚠ 只把**脱敏**后的地址回给浏览器：完整 URL 里有密码，
    // 不该出现在 server action 的返回载荷里（与页面 props 同样的道理）。
    return { ok: true, proxy: proxy ? maskProxyUrl(proxy) : null };
  } catch (e) {
    console.error('[settings] saveFetchProxy failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 算出要写进地址里的密码。
 *
 * - 用户名留空 → 去掉认证（密码一起清）
 * - 密码留空 → **沿用已保存的**（UI 不回显密码，用户不重打也不该被清掉）
 * - 其余 → 用新提交的
 */
async function resolveProxyPassword(username: string, submitted: string): Promise<string> {
  if (!username) return '';
  if (submitted) return submitted;
  try {
    const current = await getProxyConfig(pool);
    const stored = splitProxyCredentials(current.url);
    if (stored.username !== username || !stored.hasPassword || !current.url) return '';
    return decodeURIComponent(new URL(current.url).password);
  } catch {
    return '';
  }
}

/**
 * 测试抓取代理：真发一次请求到开奖数据源，看通不通。
 *
 * 为什么要有：代理地址填对了不代表能用（端口没监听、认证失败、
 * 代理自己也访问不了目标站）。不给「试一下」的按钮，用户只能
 * 去跑一次完整采集才能发现代理不通 —— 那要好几分钟。
 */
export async function testFetchProxyAction(input: {
  proxy: string;
  username: string;
  password: string;
  scopes?: string[];
}): Promise<ProxyTestResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  let base: string | null;
  try {
    base = normalizeProxyUrl(input.proxy);
  } catch (error) {
    console.error('[settings] 代理地址不合法：', error);
    return { ok: false, error: 'invalid_proxy' };
  }
  // ⚠ 地址为空 → **不能测**：那测的是直连（用户正是因为「服务器出不去网」
  // 才来配代理，直连必然失败；反过来在能直连的机器上测出来的「通过」
  // 与代理无关）—— 两种情况都给不出有效结论。
  if (!base) {
    return { ok: false, error: 'invalid_proxy', detail: '请先填写代理地址再测试' };
  }

  const username = String(input.username ?? '').trim();
  const password = await resolveProxyPassword(username, String(input.password ?? ''));
  const proxy = username ? buildProxyUrl(base, username, password) : base;

  const previousUrl = getFetchProxy();
  const previousScopes = getProxyScopes();
  const started = Date.now();
  try {
    setFetchProxy(proxy);
    // 测试时强制把「采集」这一项打开 —— 不然用户勾的只是「通知」，
    // 点测试却什么都没测到。
    setProxyScopes(
      normalizeProxyScopes([...(input.scopes ?? []), 'collect']),
    );
    // 探针用福彩官方接口（pageSize=1，返回体很小）：
    // 它需要 Referer 才能返回 JSON，跟真实抓取走的是同一套规则。
    const url =
      'https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice'
      + '?name=ssq&pageNo=1&pageSize=1&systemType=PC';
    const payload = await fetchJson(url, 'https://www.cwl.gov.cn/ygkj/wqkjgg/', 1, 'collect');
    const ms = Date.now() - started;
    const count = Array.isArray((payload as { result?: unknown[] })?.result)
      ? (payload as { result: unknown[] }).result.length
      : 0;
    return {
      ok: true,
      ms,
      proxy: proxy ? maskProxyUrl(proxy) : null,
      sample: `接口返回 ${count} 条记录`,
    };
  } catch (error) {
    const detail = describeFetchError(error);
    console.error('[settings] 代理测试失败：', detail);
    if (isProxyAuthFailure(error)) {
      // 407 是最容易误判成「密码没保存/没应用上」的一种：代理其实已经收到了
      // 我们的用户名密码，只是不认。把「这次请求到底带了什么」写进提示里。
      const sent = splitProxyCredentials(proxy);
      const auth = sent.username
        ? (sent.hasPassword
          ? `本次请求已携带用户名「${sent.username}」与密码`
          : `本次请求只携带了用户名「${sent.username}」，没有密码`)
        : '本次请求没有携带用户名/密码';
      return {
        ok: false,
        error: 'proxy_auth',
        detail: `${auth}，但代理仍返回 407（认证失败）—— 请核对用户名与密码，重新输入密码后点「保存代理」`,
      };
    }
    return { ok: false, error: 'unreachable', detail };
  } finally {
    // 复原：测试用的代理不能留在进程里影响别的请求
    setFetchProxy(previousUrl);
    setProxyScopes(previousScopes);
    await closeFetchProxy();
  }
}

/** 保留策略：登录记录 / 日志文件 / 任务记录分别保留多少天（0 表示不清理）。 */
export async function saveRetentionAction(input: RetentionConfig): Promise<RetentionSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  const fields: Array<keyof RetentionConfig> = ['loginAttemptDays', 'logDays', 'jobDays'];
  for (const field of fields) {
    const value = input[field];
    if (!Number.isInteger(value) || value < 0 || value > 3650) {
      return { ok: false, error: 'invalid_retention' };
    }
  }

  try {
    await writeSetting(pool, 'retention', {
      loginAttemptDays: input.loginAttemptDays,
      logDays: input.logDays,
      jobDays: input.jobDays,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'settings.save',
      targetType: 'settings',
      targetId: 'retention',
      detail: `登录记录 ${input.loginAttemptDays} 天 / 日志 ${input.logDays} 天 / 任务 ${input.jobDays} 天`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveRetention failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/** 定时备份：每日 fireAt 生成一份 ZIP，仅保留最近 keep 份。 */
export async function saveBackupScheduleAction(input: BackupScheduleConfig): Promise<BackupSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (typeof input.enabled !== 'boolean'
    || !isValidClock(input.fireAt)
    || !Number.isInteger(input.keep) || input.keep < 1 || input.keep > 60) {
    return { ok: false, error: 'invalid_schedule' };
  }

  try {
    await writeSetting(pool, 'backup', {
      enabled: input.enabled,
      fireAt: input.fireAt,
      keep: input.keep,
    });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'settings.save',
      targetType: 'settings',
      targetId: 'backup',
      detail: `${input.enabled ? `每日 ${input.fireAt}` : '未启用'} · 保留 ${input.keep} 份`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    revalidatePath('/admin/backup');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveBackupSchedule failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * CPU 配额：训练进程允许占用的最大比例（占空比）。
 *
 * 0.9 = 给系统留 10%。写进 settings，训练脚本启动时读取；
 * 环境变量 LOTTERY_CPU_MAX_RATIO 优先级更高（临时覆盖用）。
 */
export async function saveCpuQuotaAction(maxRatio: number): Promise<BackupSaveResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };
  if (typeof maxRatio !== 'number' || !Number.isFinite(maxRatio)
    || maxRatio < 0.1 || maxRatio > 1) {
    return { ok: false, error: 'invalid_cpu_ratio' };
  }

  try {
    await writeSetting(pool, 'cpu', { maxRatio });
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'settings.save',
      targetType: 'settings',
      targetId: 'cpu',
      detail: `训练进程 CPU 占用上限 ${Math.round(maxRatio * 100)}%`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    return { ok: true };
  } catch (e) {
    console.error('[settings] saveCpuQuota failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 立即按保留策略清理：登录记录、日志文件、已结束任务。
 * 保留天数取当前设置；返回各表删除数量，便于在界面上反馈。
 */
export async function cleanupNowAction(): Promise<CleanupResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  try {
    const cfg = await getRetentionConfig(pool);
    const loginAttempts = cfg.loginAttemptDays > 0
      ? await deleteOldLoginAttempts(pool, cfg.loginAttemptDays)
      : 0;
    const logs = cfg.logDays > 0 ? deleteOldLogFiles(cfg.logDays) : { deleted: 0, freedBytes: 0 };
    const jobs = cfg.jobDays > 0 ? await deleteFinishedJobs(cfg.jobDays) : 0;

    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'logs.cleanup',
      targetType: 'maintenance',
      targetId: 'retention',
      detail: `登录记录 ${loginAttempts} 条 / 日志 ${logs.deleted} 个 / 任务 ${jobs} 条`,
      ip: guard.ip,
    });
    revalidatePath('/admin/settings');
    revalidatePath('/admin/jobs');
    return {
      ok: true,
      loginAttempts,
      logFiles: logs.deleted,
      jobs,
      freedBytes: logs.freedBytes,
    };
  } catch (e) {
    console.error('[settings] cleanupNow failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

/** 立即生成一份服务端备份归档（与定时备份同一套文件格式）。 */
export async function backupNowAction(): Promise<BackupNowResult> {
  const guard = await requireAdminAction();
  if (!guard.ok) return { ok: false, error: guard.error };

  try {
    const result = await createBackupArchive(pool);
    await writeAudit(pool, {
      actorId: guard.session.userId,
      actorEmail: guard.session.email,
      action: 'backup.export',
      targetType: 'backup',
      targetId: result.name,
      detail: `${(result.bytes / 1024).toFixed(1)} KB`,
      ip: guard.ip,
    });
    revalidatePath('/admin/backup');
    revalidatePath('/admin/settings');
    return { ok: true, name: result.name, bytes: result.bytes };
  } catch (e) {
    console.error('[settings] backupNow failed:', e);
    return { ok: false, error: 'backup_failed' };
  }
}
