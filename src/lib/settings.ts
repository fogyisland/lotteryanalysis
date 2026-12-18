import type { Db } from './db/client';
import type { NotifyConfig, NotifyEvent } from './notify/types';
import { NOTIFY_EVENTS } from './notify/types';
import { isDbConfigured } from './db/config';
import {
  normalizeProxyUrl, normalizeProxyScopes, DEFAULT_PROXY_SCOPES, type ProxyScope,
} from './proxy';

export type SettingsKey =
  | 'schedule' | 'alerts' | 'poll' | 'last_triggered_date' | 'notify' | 'smtp'
  | 'collect' | 'retention' | 'backup' | 'last_backup_date' | 'cpu' | 'site'
  | 'proxy' | 'train';

export interface ScheduleConfig { fireAt: string }
export interface AlertsConfig { enabled: boolean; webhookUrl: string | null }
export interface PollConfig { logPollMs: number; heartbeatMs: number }

/** 采集范围：默认每次只抓每个彩种最近 N 期（N=3）。 */
export interface CollectConfig { recentDraws: number }

/**
 * 代理配置：地址 + **哪些出站请求走代理**。
 *
 * 为什么单独一个设置键（而不是塞进 collect）：代理影响的不止采集
 * （还有企业微信通知、告警 webhook），它是一份全局的出网配置。
 */
export interface ProxyConfig {
  /** HTTP 代理地址；null = 直连。 */
  url: string | null;
  /** 哪些出站请求走代理（见 src/lib/proxy.ts 的 PROXY_SCOPES）。 */
  scopes: ProxyScope[];
}

/** 数据保留策略（单位：天）。0 表示不自动清理。 */
export interface RetentionConfig {
  loginAttemptDays: number;
  logDays: number;
  jobDays: number;
}

/** 定时备份：按天在 fireAt 生成服务端 ZIP，保留最近 keep 份。 */
export interface BackupScheduleConfig {
  enabled: boolean;
  fireAt: string;
  keep: number;
}

/**
 * CPU 配额：训练进程允许占用的最大比例（占空比）。
 * 0.9 = 给系统留 10%。1 = 不限速。
 */
export interface CpuConfig {
  maxRatio: number;
}

/**
 * 训练参数默认值（后台「训练设置」页可改）。
 *
 * 为什么存起来：以前训练页的轮数是**组件里的局部 state**（每次刷新都回到 100），
 * 想用 30 轮就得每次重新填；而且「训练设置」这个页面根本不存在 ——
 * 预设编辑、默认轮数、后端状态全挤在训练页里。
 */
export interface TrainConfig {
  /** 新建训练时的默认轮数（1–500）。 */
  defaultEpochs: number;
  /** 新建训练时的默认批大小（1–512）。 */
  defaultBatchSize: number;
}

/** 站点品牌：网站名称与一句话介绍（初始化向导第 ③ 页可改）。 */
export interface SiteConfig {
  name: string;
  tagline: string;
}

/** 邮件通知通道配置。密码以明文存于 settings（与其他配置一致），UI 不回显。 */
export interface SmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  /** 465 通常 true，587/25 通常 false */
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string[];
  events: NotifyEvent[];
  /**
   * 允许自签名 / 不受信任的 TLS 证书（默认 false）。
   *
   * 内网自建邮件服务器常用自签名证书，但把它当默认值意味着**任何网络路径上
   * 的中间人都能读走 SMTP AUTH 凭据**（授权码 = 邮箱密码）。所以默认校验，
   * 只在这个开关被显式打开时才放宽。
   */
  allowSelfSigned?: boolean;
}

export const DEFAULTS = {
  // 22:00 —— 各彩种的开奖时间都在 20:00–22:00 之间（双色球 21:15、大乐透 21:25、
  // 快乐8 21:30）。早先的 02:30 意味着「凌晨两点去抓当天数据」——那时所有彩种
  // 都还没开奖，任务必然落进 no_data，永远抓不到当天的新期号。
  schedule: { fireAt: '22:00' },
  alerts: { enabled: false, webhookUrl: null },
  poll: { logPollMs: 250, heartbeatMs: 15_000 },
  last_triggered_date: null,
  notify: { channels: [] } as NotifyConfig,
  collect: { recentDraws: 3 } as CollectConfig,
  proxy: { url: null, scopes: [...DEFAULT_PROXY_SCOPES] } as ProxyConfig,
  retention: { loginAttemptDays: 30, logDays: 30, jobDays: 90 } as RetentionConfig,
  backup: { enabled: false, fireAt: '03:30', keep: 7 } as BackupScheduleConfig,
  last_backup_date: null,
  // 训练进程的 CPU 占用上限（占空比）。0.9 = 给系统留 10%。
  cpu: { maxRatio: 0.9 } as CpuConfig,
  // 训练参数默认值（后台「训练设置」页可改）
  train: { defaultEpochs: 100, defaultBatchSize: 32 } as TrainConfig,
  // 站点品牌（初始化向导第 ③ 页可改；营销文案与配色不在此列）
  site: { name: '洛书数洛', tagline: '九宫数理，洛书之美' } as SiteConfig,
  smtp: {
    enabled: false, host: '', port: 587, secure: false,
    user: '', pass: '', from: '', to: [], events: [],
    allowSelfSigned: false,
  } as SmtpConfig,
} as const;

export async function readSetting<T>(
  db: Db, key: SettingsKey, fallback: T, parse: (raw: string) => T,
): Promise<T> {
  try {
    const [rows] = await db.query(
      `SELECT value FROM settings WHERE \`key\` = ?`,
      [key],
    );
    const row = (rows as Array<{ value: string }>)[0];
    if (!row) return fallback;
    return parse(row.value);
  } catch (error) {
    // 读不到就回落默认值（一个设置项读不出来不该让整页 500），但**必须留痕**：
    // 早先这里静默吞掉一切 —— 数据库抖动 / 连接池耗尽时，告警、定时备份、代理
    // 会悄悄退回默认值（告警关掉、备份停掉、采集改直连然后超时），运维在页面上
    // 完全看不出来。现在至少日志里能看见是哪一项、为什么失败。
    console.error(`[settings] 读取设置「${key}」失败，使用默认值：`, error);
    return fallback;
  }
}

export async function writeSetting<T>(
  db: Db, key: SettingsKey, value: T,
  serialize: (v: T) => string = JSON.stringify,
): Promise<void> {
  await db.query(
    `INSERT INTO settings(\`key\`, value) VALUES(?, ?)
     ON DUPLICATE KEY UPDATE value=VALUES(value), updated_at=NOW()`,
    [key, serialize(value)],
  );
}

function parseFireAt(raw: string): ScheduleConfig {
  const j = JSON.parse(raw) as ScheduleConfig;
  const m = j.fireAt.match(/^\d{2}:\d{2}$/);
  if (!m) throw new Error('bad format');
  const parts = j.fireAt.split(':').map(Number);
  const hh = parts[0]!;
  const mm = parts[1]!;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error('out of range');
  return j;
}

function parseAlerts(raw: string): AlertsConfig {
  const j = JSON.parse(raw) as AlertsConfig;
  if (typeof j.enabled !== 'boolean') throw new Error('enabled not bool');
  if (j.webhookUrl !== null && typeof j.webhookUrl !== 'string') throw new Error('bad url');
  return j;
}

function parsePoll(raw: string): PollConfig {
  const j = JSON.parse(raw) as PollConfig;
  if (typeof j.logPollMs !== 'number' || j.logPollMs < 50 || j.logPollMs > 60000) throw new Error('bad logPollMs');
  if (typeof j.heartbeatMs !== 'number' || j.heartbeatMs < 50 || j.heartbeatMs > 60000) throw new Error('bad heartbeatMs');
  return j;
}

function parseNotify(raw: string): NotifyConfig {
  const j = JSON.parse(raw) as NotifyConfig;
  if (!j || !Array.isArray(j.channels)) throw new Error('bad channels');
  for (const c of j.channels) {
    if (typeof c.id !== 'string' || c.id.length === 0 || c.id.length > 64) throw new Error('bad channel id');
    if (typeof c.name !== 'string' || c.name.length === 0 || c.name.length > 64) throw new Error('bad channel name');
    if (typeof c.webhookUrl !== 'string' || !/^https?:\/\//.test(c.webhookUrl)) throw new Error('bad channel url');
    if (typeof c.enabled !== 'boolean') throw new Error('bad channel enabled');
    if (!Array.isArray(c.events) || c.events.some((e) => !NOTIFY_EVENTS.includes(e as NotifyEvent))) {
      throw new Error('bad channel events');
    }
  }
  return j;
}

function parseSmtp(raw: string): SmtpConfig {
  const j = JSON.parse(raw) as SmtpConfig;
  if (typeof j.enabled !== 'boolean') throw new Error('bad enabled');
  if (typeof j.host !== 'string') throw new Error('bad host');
  if (!Number.isInteger(j.port) || j.port < 1 || j.port > 65535) throw new Error('bad port');
  if (typeof j.secure !== 'boolean') throw new Error('bad secure');
  if (typeof j.user !== 'string' || typeof j.pass !== 'string' || typeof j.from !== 'string') throw new Error('bad credentials');
  if (!Array.isArray(j.to) || j.to.some((x) => typeof x !== 'string')) throw new Error('bad recipients');
  if (!Array.isArray(j.events) || j.events.some((e) => !NOTIFY_EVENTS.includes(e as NotifyEvent))) throw new Error('bad events');
  if (j.allowSelfSigned !== undefined && typeof j.allowSelfSigned !== 'boolean') throw new Error('bad allowSelfSigned');
  return j;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function getScheduleTime(db: Db): Promise<ScheduleConfig> {
  return readSetting(db, 'schedule', DEFAULTS.schedule, parseFireAt);
}

export async function getAlertsConfig(db: Db): Promise<AlertsConfig> {
  return readSetting(db, 'alerts', DEFAULTS.alerts, parseAlerts);
}

export async function getPollIntervals(db: Db): Promise<PollConfig> {
  return readSetting(db, 'poll', DEFAULTS.poll, parsePoll);
}

export async function getNotifyConfig(db: Db): Promise<NotifyConfig> {
  return readSetting(db, 'notify', DEFAULTS.notify, parseNotify);
}

export async function getSmtpConfig(db: Db): Promise<SmtpConfig> {
  return readSetting(db, 'smtp', DEFAULTS.smtp, parseSmtp);
}

function parseCollect(raw: string): CollectConfig {
  const j = JSON.parse(raw) as Partial<CollectConfig>;
  if (!Number.isInteger(j.recentDraws) || j.recentDraws! < 1 || j.recentDraws! > 100) {
    throw new Error('bad recentDraws');
  }
  return { recentDraws: j.recentDraws! };
}

function parseProxy(raw: string): ProxyConfig {
  const j = JSON.parse(raw) as Partial<ProxyConfig>;
  let url: string | null = null;
  if (typeof j.url === 'string' && j.url.trim() !== '') {
    try {
      url = normalizeProxyUrl(j.url);
    } catch (error) {
      // 代理地址格式不对 → 只当直连，**不要**把整个配置打回默认值
      // （那样用户勾选的范围也会被清掉）。
      console.error('[settings] 代理地址格式不对，按直连处理：', error);
      url = null;
    }
  }
  return { url, scopes: normalizeProxyScopes(j.scopes) };
}

function parseRetention(raw: string): RetentionConfig {
  const j = JSON.parse(raw) as RetentionConfig;
  const keys: Array<keyof RetentionConfig> = ['loginAttemptDays', 'logDays', 'jobDays'];
  for (const key of keys) {
    const value = j[key];
    if (!Number.isInteger(value) || value < 0 || value > 3650) throw new Error(`bad ${key}`);
  }
  return j;
}

function parseBackup(raw: string): BackupScheduleConfig {
  const j = JSON.parse(raw) as BackupScheduleConfig;
  if (typeof j.enabled !== 'boolean') throw new Error('bad enabled');
  if (!Number.isInteger(j.keep) || j.keep < 1 || j.keep > 60) throw new Error('bad keep');
  if (typeof j.fireAt !== 'string' || !/^\d{2}:\d{2}$/.test(j.fireAt)) throw new Error('bad fireAt');
  const [hh, mm] = j.fireAt.split(':').map(Number) as [number, number];
  if (hh > 23 || mm > 59) throw new Error('bad fireAt');
  return j;
}

export async function getCollectConfig(db: Db): Promise<CollectConfig> {
  return readSetting(db, 'collect', DEFAULTS.collect, parseCollect);
}

/** 代理配置：地址 + 哪些出站请求走代理。 */
export async function getProxyConfig(db: Db): Promise<ProxyConfig> {
  return readSetting(db, 'proxy', DEFAULTS.proxy, parseProxy);
}

export async function getRetentionConfig(db: Db): Promise<RetentionConfig> {
  return readSetting(db, 'retention', DEFAULTS.retention, parseRetention);
}

export async function getBackupConfig(db: Db): Promise<BackupScheduleConfig> {
  return readSetting(db, 'backup', DEFAULTS.backup, parseBackup);
}

/** CPU 配额配置（训练进程的占空比上限）。 */
export async function getCpuConfig(db: Db): Promise<CpuConfig> {
  return readSetting(db, 'cpu', DEFAULTS.cpu, (raw) => {
    const j = JSON.parse(raw) as { maxRatio?: number };
    const ratio = Number(j.maxRatio);
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) throw new Error('bad maxRatio');
    return { maxRatio: ratio };
  });
}

/** 训练参数默认值（后台「训练设置」页）。 */
export async function getTrainConfig(db: Db): Promise<TrainConfig> {
  return readSetting(db, 'train', DEFAULTS.train, (raw) => {
    const j = JSON.parse(raw) as { defaultEpochs?: number; defaultBatchSize?: number };
    const epochs = Number(j.defaultEpochs);
    const batchSize = Number(j.defaultBatchSize);
    if (!Number.isInteger(epochs) || epochs < 1 || epochs > 500) throw new Error('bad defaultEpochs');
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 512) {
      throw new Error('bad defaultBatchSize');
    }
    return { defaultEpochs: epochs, defaultBatchSize: batchSize };
  });
}

/**
 * 站点品牌配置。
 *
 * 数据库连不上时（初始化向导第 ① 页还没配好）回退到默认值 —— 品牌名不能
 * 因为数据库暂时不可用就整个页面打不开。
 */
export async function getSiteConfig(db: Db): Promise<SiteConfig> {
  // 还没配置数据库连接时**根本不查**。
  //
  // 为什么：这个函数在根布局的 generateMetadata 里，**每个页面每个请求**都会
  // 调一次。数据库没配时每次查询都必然抛「Access denied for user ''」——
  // 那是「还没初始化」的正常状态，不是错误，不该刷屏。
  if (!isDbConfigured()) {
    return DEFAULTS.site;
  }
  // 「配了但连不上 / 值解析失败」由 readSetting 兜底：回落默认值并打日志
  // （品牌名不能因为数据库暂时不可用就整个页面打不开）。
  return readSetting(db, 'site', DEFAULTS.site, (raw) => {
    const j = JSON.parse(raw) as { name?: string; tagline?: string };
    const name = typeof j.name === 'string' && j.name.trim() !== '' ? j.name.trim() : DEFAULTS.site.name;
    const tagline = typeof j.tagline === 'string' ? j.tagline.trim() : DEFAULTS.site.tagline;
    return { name, tagline };
  });
}

/** 只要网站名称（页面标题、品牌位用）。 */
export async function getSiteName(db: Db): Promise<string> {
  return (await getSiteConfig(db)).name;
}

export async function getLastBackupDate(db: Db): Promise<string | null> {
  return readSetting(db, 'last_backup_date', null, (raw) => {
    const j = JSON.parse(raw);
    if (typeof j !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j)) throw new Error('bad date');
    return j;
  });
}

export async function markBackupToday(db: Db, date: Date = new Date()): Promise<void> {
  await writeSetting(db, 'last_backup_date', ymd(date));
}

export async function getLastTriggeredDate(db: Db): Promise<string | null> {
  return readSetting(db, 'last_triggered_date', null, (raw) => {
    const j = JSON.parse(raw);
    if (typeof j !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j)) throw new Error('bad date');
    return j;
  });
}

export async function markTriggeredToday(db: Db): Promise<void> {
  await writeSetting(db, 'last_triggered_date', ymd(new Date()));
}
