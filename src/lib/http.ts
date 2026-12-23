const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import {
  normalizeProxyUrl, normalizeProxyScopes, PROXY_ENV_VAR,
  DEFAULT_PROXY_SCOPES, type ProxyScope,
} from './proxy';

export const DEFAULT_DELAY_MS = 300;

/**
 * 单次出站请求的超时（毫秒）。
 *
 * 为什么必须设：没有超时的 fetch 在「对端接受连接但永不返回」（被墙、运营商
 * 黑洞、代理挂死）时会**永久挂住**。采集脚本是被调度器 spawn 的子进程，
 * 挂住 = 任务显示「运行中」直到看门狗判定超时，期间白占一个进程；
 * 而调度器里的告警 webhook 一挂，整轮 tick 也会卡在 await 上。
 * 20 秒足够任何一次「查一页开奖 JSON」用；失败会按既有逻辑重试。
 */
export const DEFAULT_HTTP_TIMEOUT_MS = 20_000;

/**
 * 组合「调用方自己的 signal」与「超时 signal」。
 *
 * 不直接用 `AbortSignal.any`：它要求 Node ≥ 20.3，而这里手工组合的代价很小，
 * 且行为完全可控（先到者生效）。调用方 signal 已经 abort 时直接返回它，
 * 省掉一次无意义的监听。
 */
function withTimeout(ms: number, existing?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!existing) return timeout;
  if (existing.aborted) return existing;
  const controller = new AbortController();
  const abort = (reason: unknown): void => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  existing.addEventListener('abort', () => abort(existing.reason), { once: true });
  timeout.addEventListener('abort', () => abort(timeout.reason), { once: true });
  return controller.signal;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpError extends Error {}

/**
 * 把 fetch / undici 的嵌套错误展开成一句能看懂的原因。
 *
 * undici 走代理失败时抛的是 `TypeError: fetch failed`，真正的原因藏在
 * `cause.cause.message`（例如 `Proxy response (407) !== 200 when HTTP Tunneling`）。
 * 只取 `error.message` 的话，日志与后台「测试代理」只会显示一句 `fetch failed`，
 * 分不清是认证失败、代理连不上，还是代理自己出不去。
 */
function describeSingleError(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as { message?: unknown; code?: unknown };
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
    if (typeof obj.code === 'string' && obj.code.trim()) return obj.code;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function describeFetchError(error: unknown): string {
  const messages: string[] = [];
  const push = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed && !messages.includes(trimmed)) messages.push(trimmed);
  };
  const walk = (current: unknown, depth: number): void => {
    if (current === undefined || current === null || depth > 6) return;
    if (current instanceof AggregateError && Array.isArray(current.errors)) {
      push(describeSingleError(current));
      for (const item of current.errors) walk(item, depth + 1);
      return;
    }
    push(describeSingleError(current));
    if (typeof current === 'object') {
      const cause = (current as { cause?: unknown }).cause;
      if (cause !== undefined) walk(cause, depth + 1);
    }
  };
  walk(error, 0);
  return messages.join(' → ') || '未知错误';
}

/**
 * 错误链里是否包含代理认证失败（HTTP 407）。
 *
 * 限定在「代理语境」：undici 的隧道错误是 `Proxy response (407) !== 200 when
 * HTTP Tunneling`，代理直接回 HTTP 响应时是 `HTTP 407`。避免误命中其他恰好
 * 带 "(407)" 的文本。
 */
export function isProxyAuthFailure(error: unknown): boolean {
  return /proxy[^\n]*\(?407\)?|proxy authentication required|HTTP 407/i.test(describeFetchError(error));
}

/**
 * 代理的运行时状态。
 *
 * ⚠ **必须挂在 globalThis 上**，不能用模块级变量：
 *
 * Next 16 有**两套 Turbopack 运行时**（nodejs 与 ssr），同一份源码模块会被
 * **各自实例化一次** → 模块级变量在两个运行时里各有一份、互不可见。
 * 而它们的分工正好把这件事放大：
 *   · server action（后台「保存代理」）→ **ssr 运行时**
 *   · 调度器（企微告警 / 告警 webhook）与 /api 路由 → **nodejs 运行时**
 * 于是「后台改了代理 → 调度器还在用旧的」—— 与文档里「改完立刻生效」的
 * 承诺直接矛盾。globalThis 是同一个进程里两个运行时**共享**的 ✓
 * （src/instrumentation.ts 的 __lotterySchedulerStarted 就是同样的用法）。
 */
interface ProxyRuntimeState {
  /** 显式设置的代理地址（null = 不覆盖，走环境变量）。 */
  explicitProxyUrl: string | null;
  /** 哪些出站请求走代理。 */
  enabledScopes: ProxyScope[];
  /** 复用的代理 agent（每次新建会漏连接）。 */
  agent: Dispatcher | null;
  /** agent 对应的代理地址（换代理要换 agent）。 */
  agentUrl: string | null;
}

const PROXY_STATE_KEY = '__lotteryProxyRuntimeState';

function proxyState(): ProxyRuntimeState {
  const holder = globalThis as unknown as Record<string, ProxyRuntimeState | undefined>;
  const existing = holder[PROXY_STATE_KEY];
  if (existing) return existing;
  const created: ProxyRuntimeState = {
    explicitProxyUrl: null,
    enabledScopes: [...DEFAULT_PROXY_SCOPES],
    agent: null,
    agentUrl: null,
  };
  holder[PROXY_STATE_KEY] = created;
  return created;
}

/**
 * 设置抓取代理（传 null / 空串 = 不覆盖，回落到环境变量）。
 *
 * 调用方：采集脚本启动时读数据库里的设置；后台保存设置后立即刷新；
 * 后台的「测试代理」会临时设置。
 */
export function setFetchProxy(url: string | null | undefined): void {
  const normalized = normalizeProxyUrl(url);
  const state = proxyState();
  if (normalized === state.explicitProxyUrl) return;
  state.explicitProxyUrl = normalized;
  // 换代理必须换 agent（agent 绑定了目标代理）
  void closeFetchProxy();
}

/** 设置哪些出站请求走代理。 */
export function setProxyScopes(scopes: readonly ProxyScope[]): void {
  proxyState().enabledScopes = normalizeProxyScopes([...scopes]);
}

/** 当前勾选了哪些范围。 */
export function getProxyScopes(): ProxyScope[] {
  return [...proxyState().enabledScopes];
}

/**
 * 某个范围的请求要不要走代理。
 *
 * @param scope 这个请求属于哪一类（采集 / 企业微信 / 告警 webhook）
 */
export function scopeUsesProxy(scope: ProxyScope): boolean {
  return proxyState().enabledScopes.includes(scope) && getFetchProxy() !== null;
}

/** 当前生效的代理地址（null = 直连）。 */
export function getFetchProxy(): string | null {
  const explicit = proxyState().explicitProxyUrl;
  if (explicit) return explicit;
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
  const state = proxyState();
  const agent = state.agent;
  state.agent = null;
  state.agentUrl = null;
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
async function request(
  url: string,
  referer: string,
  scope: ProxyScope,
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS,
  proxyOverride?: string | null,
): Promise<FetchOutcome> {
  const headers: Record<string, string> = {
    'User-Agent': UA,
    Referer: referer,
    Accept: 'application/json, text/javascript, */*; q=0.01',
  };
  const signal = AbortSignal.timeout(timeoutMs);

  const isOverride = proxyOverride !== undefined;
  const proxy = isOverride
    ? (proxyOverride ?? null)
    : (scopeUsesProxy(scope) ? getFetchProxy() : null);
  if (!proxy) {
    const res = await fetch(url, { headers, signal });
    return { ok: res.ok, status: res.status, text: await res.text() };
  }

  if (isOverride) {
    // 一次性代理（后台「测试代理」用）：不碰全局状态，避免并发请求走错代理
    // 或把环境变量固化成显式设置。用完即关。
    const agent = new ProxyAgent(proxy);
    try {
      const res = await undiciFetch(url, { headers, dispatcher: agent, signal });
      return { ok: res.ok, status: res.status, text: await res.text() };
    } finally {
      try {
        await agent.close();
      } catch {
        // 关不掉也无所谓：进程退出时会被回收
      }
    }
  }

  const state = proxyState();
  if (!state.agent || state.agentUrl !== proxy) {
    await closeFetchProxy();
    state.agent = new ProxyAgent(proxy);
    state.agentUrl = proxy;
  }
  const res = await undiciFetch(url, { headers, dispatcher: state.agent, signal });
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
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; text: string }> {
  const headers: Record<string, string> = { 'User-Agent': UA, ...(init.headers ?? {}) };
  const { signal: callerSignal, ...rest } = init;
  const signal = withTimeout(timeoutMs, callerSignal);
  const proxy = scopeUsesProxy(scope) ? getFetchProxy() : null;

  if (!proxy) {
    const res = await fetch(url, { ...rest, headers, signal });
    return { ok: res.ok, status: res.status, text: await res.text() };
  }
  const state = proxyState();
  if (!state.agent || state.agentUrl !== proxy) {
    await closeFetchProxy();
    state.agent = new ProxyAgent(proxy);
    state.agentUrl = proxy;
  }
  const res = await undiciFetch(url, { ...rest, headers, dispatcher: state.agent, signal });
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
  proxyOverride?: string | null,
): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await request(url, referer, scope, DEFAULT_HTTP_TIMEOUT_MS, proxyOverride);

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
      // 407 认证失败重试多少次都是同样结果，白等还多打日志
      if (isProxyAuthFailure(err)) break;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${describeFetchError(lastError)}`);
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
      if (isProxyAuthFailure(err)) break;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${describeFetchError(lastError)}`);
}
