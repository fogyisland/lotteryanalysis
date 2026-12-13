const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import {
  normalizeProxyUrl, normalizeProxyScopes, PROXY_ENV_VAR,
  DEFAULT_PROXY_SCOPES, type ProxyScope,
} from './proxy';

export const DEFAULT_DELAY_MS = 300;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpError extends Error {}

/**
 * 显式设置的抓取代理（null = 不覆盖，走环境变量）。
 *
 * 为什么是「显式 > 环境变量」：环境变量是服务器级的默认（写在 .env 里），
 * 数据库里的设置是运行期可改的（后台页面）—— 后台改了要能立刻生效，
 * 不能被 .env 里的旧值压住。
 */
let explicitProxyUrl: string | null = null;

/**
 * 哪些出站请求走代理。
 *
 * 为什么要「范围」：代理往往只对某些目标有用（服务器在香港时，开奖数据源
 * 要经大陆代理，而企业微信通知直连更快）。一个总开关会把所有出站流量
 * 都拖进代理。
 */
let enabledScopes: ProxyScope[] = [...DEFAULT_PROXY_SCOPES];

/** 代理 agent（复用一个：每次请求新建会漏连接）。 */
let proxyAgent: Dispatcher | null = null;
let proxyAgentUrl: string | null = null;

/**
 * 设置抓取代理（传 null / 空串 = 不覆盖，回落到环境变量）。
 *
 * 调用方：采集脚本启动时读数据库里的设置；后台保存设置后立即刷新；
 * 后台的「测试代理」会临时设置。
 */
export function setFetchProxy(url: string | null | undefined): void {
  const normalized = normalizeProxyUrl(url);
  if (normalized === explicitProxyUrl) return;
  explicitProxyUrl = normalized;
  // 换代理必须换 agent（agent 绑定了目标代理）
  void closeFetchProxy();
}

/** 设置哪些出站请求走代理。 */
export function setProxyScopes(scopes: readonly ProxyScope[]): void {
  enabledScopes = normalizeProxyScopes([...scopes]);
}

/** 当前勾选了哪些范围。 */
export function getProxyScopes(): ProxyScope[] {
  return [...enabledScopes];
}

/**
 * 某个范围的请求要不要走代理。
 *
 * @param scope 这个请求属于哪一类（采集 / 企业微信 / 告警 webhook）
 */
export function scopeUsesProxy(scope: ProxyScope): boolean {
  return enabledScopes.includes(scope) && getFetchProxy() !== null;
}

/** 当前生效的代理地址（null = 直连）。 */
export function getFetchProxy(): string | null {
  if (explicitProxyUrl) return explicitProxyUrl;
  const fromEnv = process.env[PROXY_ENV_VAR];
  if (!fromEnv || fromEnv.trim() === '') return null;
  try {
    return normalizeProxyUrl(fromEnv);
  } catch {
    // 环境变量写错了不该让整个采集崩掉 —— 按直连处理，并在日志里说清楚
    console.error(`[http] 环境变量 ${PROXY_ENV_VAR} 的地址格式不对，按直连处理`);
    return null;
  }
}

/**
 * 关掉代理连接。
 *
 * 必须调用：代理 agent 持有 socket，不关的话 **node 进程不会退出**
 * （采集脚本会永远挂着，调度器那边看到的是「任务一直在跑」）。
 */
export async function closeFetchProxy(): Promise<void> {
  const agent = proxyAgent;
  proxyAgent = null;
  proxyAgentUrl = null;
  if (!agent) return;
  try {
    await agent.close();
  } catch {
    // 关不掉也无所谓：进程退出时会被回收
  }
}

/** 一次 HTTP 请求的结果（把两种 fetch 的响应统一成同一形状）。 */
interface FetchOutcome {
  ok: boolean;
  status: number;
  text: string;
}

/**
 * 发一次请求（直连或走代理）。
 *
 * 为什么走代理时用 **undici 自己的 fetch** 而不是全局 fetch：
 * 全局 fetch 用的是 Node 内置的那份 undici，把外部 undici 的 ProxyAgent
 * 塞给它可能出现「dispatcher 不兼容」（两个 undici 大版本不一致时）。
 * 同一个 undici 内部的 fetch + ProxyAgent 就没有这个问题 ✓。
 */
async function request(url: string, referer: string, scope: ProxyScope): Promise<FetchOutcome> {
  const headers: Record<string, string> = {
    'User-Agent': UA,
    Referer: referer,
    Accept: 'application/json, text/javascript, */*; q=0.01',
  };

  const proxy = scopeUsesProxy(scope) ? getFetchProxy() : null;
  if (!proxy) {
    const res = await fetch(url, { headers });
    return { ok: res.ok, status: res.status, text: await res.text() };
  }

  if (!proxyAgent || proxyAgentUrl !== proxy) {
    await closeFetchProxy();
    proxyAgent = new ProxyAgent(proxy);
    proxyAgentUrl = proxy;
  }
  const res = await undiciFetch(url, { headers, dispatcher: proxyAgent });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

/**
 * 发一次「非抓取」的外部请求（通知、告警 webhook…），按范围决定走不走代理。
 *
 * 与 fetchJson 的区别：这里要自己处理响应体（通知的响应是 JSONP/文本，
 * 各不相同），所以只提供「发出去」这一步。
 */
export async function fetchExternal(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
  scope: ProxyScope,
): Promise<{ ok: boolean; status: number; text: string }> {
  const headers: Record<string, string> = { 'User-Agent': UA, ...(init.headers ?? {}) };
  const proxy = scopeUsesProxy(scope) ? getFetchProxy() : null;

  if (!proxy) {
    const res = await fetch(url, { ...init, headers });
    return { ok: res.ok, status: res.status, text: await res.text() };
  }
  if (!proxyAgent || proxyAgentUrl !== proxy) {
    await closeFetchProxy();
    proxyAgent = new ProxyAgent(proxy);
    proxyAgentUrl = proxy;
  }
  const res = await undiciFetch(url, { ...init, headers, dispatcher: proxyAgent });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

/**
 * 带重试的 JSON 抓取。
 *
 * 两个源都会在被限流时返回 HTML 错误页而非 JSON（实测福彩在缺少 Referer 时
 * 直接返回空响应），因此「响应不是合法 JSON」与网络错误同等对待、一并重试。
 */
export async function fetchJson(
  url: string,
  referer: string,
  attempts = 3,
  scope: ProxyScope = 'collect',
): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await request(url, referer, scope);

      if (!res.ok) throw new HttpError(`HTTP ${res.status}`);

      const text = res.text;
      if (text.trim() === '') throw new HttpError('空响应');

      try {
        return JSON.parse(text);
      } catch {
        throw new HttpError(`响应不是合法 JSON（前120字符：${text.slice(0, 120)}）`);
      }
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${(lastError as Error)?.message ?? lastError}`);
}

/**
 * zhcw 接口返回 JSONP 而非裸 JSON：`cb({...})`。
 * 抓取阶段需要先剥掉包装再 JSON.parse，且存档必须保存剥后的文本，
 * 这样 --replay 时不会因为已经是 JSON 而被误判。
 */
export function stripJsonp(text: string): string {
  const m = /^\s*\w+\s*\(\s*([\s\S]*?)\s*\)\s*$/.exec(text);
  return m ? m[1]! : text;
}

export async function fetchJsonp(
  url: string,
  referer: string,
  attempts = 3,
  scope: ProxyScope = 'collect',
): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await request(url, referer, scope);

      if (!res.ok) throw new HttpError(`HTTP ${res.status}`);

      const text = res.text;
      if (text.trim() === '') throw new HttpError('空响应');

      try {
        return JSON.parse(stripJsonp(text));
      } catch {
        throw new HttpError(`响应不是合法 JSONP（前120字符：${text.slice(0, 120)}）`);
      }
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${(lastError as Error)?.message ?? lastError}`);
}
