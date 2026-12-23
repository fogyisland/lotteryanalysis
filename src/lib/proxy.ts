// src/lib/proxy.ts
//
// 抓取代理（HTTP 代理）的地址解析与展示。
//
// 为什么需要：服务器的出口网络访问不到开奖数据源
// （实测：www.cwl.gov.cn / jc.zhcw.com / webapi.sporttery.cn 直连超时或被拒），
// 必须经由一个 HTTP 代理出网。
//
// ## 支持什么协议
//
// 只支持 **http:// 与 https://** 的 HTTP 代理。
//
// 为什么不支持 socks5://：Node 内置 fetch（undici）的 ProxyAgent 只实现了
// HTTP 代理（CONNECT 隧道 + 绝对 URI 转发），没有 SOCKS 支持。
// 硬塞一个 socks5 地址进去的表现是「连不上」而不是「明确报错」——
// 那比不支持更糟。
//
// 实际怎么绕开：Clash / V2Ray / sing-box 都提供 **mixed（混合）端口**，
// 同一个端口同时收 HTTP 和 SOCKS5 —— 用它的 HTTP 端口即可：
//   Clash 默认 7890（mixed）· V2Ray 默认 10809（http）· sing-box 默认 2080

/** 代理地址的环境变量名（服务器级默认，数据库里的设置优先）。 */
export const PROXY_ENV_VAR = 'LOTTERY_FETCH_PROXY';

/**
 * 哪些出站请求可以走代理。
 *
 * 为什么要有「范围」而不是一个总开关：代理往往**只对某些目标有用**——
 * 比如服务器在香港，开奖数据源要经大陆代理，而企业微信通知直连就很快
 * （绕一圈反而慢、还可能触发风控）。一个总开关会把所有出站流量都拖进代理。
 *
 * 邮件（SMTP）不在列表里：它不是 HTTP，代理机制完全不同
 * （nodemailer 要的是 SOCKS/HTTP CONNECT 隧道，另一套配置）。
 */
export const PROXY_SCOPES = ['collect', 'wecom', 'alerts'] as const;

export type ProxyScope = typeof PROXY_SCOPES[number];

/** 界面上给用户看的名字。 */
export const PROXY_SCOPE_LABELS: Record<ProxyScope, string> = {
  collect: '开奖数据采集',
  wecom: '企业微信通知',
  alerts: '通用告警 webhook',
};

/** 默认勾选的范围（只勾采集 —— 那是最常需要代理的）。 */
export const DEFAULT_PROXY_SCOPES: ProxyScope[] = ['collect'];

/** 把任意字符串数组过滤成合法的 scope（去重、剔除非法值）。 */
export function normalizeProxyScopes(raw: unknown): ProxyScope[] {
  if (!Array.isArray(raw)) return [...DEFAULT_PROXY_SCOPES];
  const valid = raw.filter(
    (item): item is ProxyScope => typeof item === 'string'
      && (PROXY_SCOPES as readonly string[]).includes(item),
  );
  return [...new Set(valid)];
}

/**
 * 规范化代理地址；空值 → null（表示直连）。
 *
 * 容忍「没写协议」：`1.2.3.4:8080` → `http://1.2.3.4:8080`
 * （代理服务商通常给的是主机 + 端口 + 用户名 + 密码，分开四项）。
 *
 * @throws 地址格式不对时抛错（带人话原因）
 */
export function normalizeProxyUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  // 没有协议就补 http:// —— 注意要认「://」才算协议：
  // 「localhost:7890」里的 "localhost:" 不是协议（没有 //）。
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const withScheme = hasScheme ? trimmed : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('代理地址格式不对（要像 1.2.3.4:8080 或 http://1.2.3.4:8080 这样）');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `不支持的代理协议「${parsed.protocol}」—— 只支持 http:// 与 https:// 的 HTTP 代理`
      + '（Clash / V2Ray 的 mixed 或 http 端口就是这种；SOCKS5 端口不行）',
    );
  }
  // 没写协议时，主机部分要**像**主机名或 IP（含点、或 localhost）——
  // 否则任何乱码都能被当成一个「合法」的主机名，等到测试代理时才报「连不上」，
  // 用户根本不知道是地址写错了。
  if (!hasScheme) {
    const hostPort = trimmed.split('/')[0]!.split('@').pop()!;
    const isIpv6 = /^\[[0-9a-fA-F:.]+\](:\d+)?$/.test(hostPort);
    const hostOnly = hostPort.replace(/:\d+$/, '');
    if (!isIpv6 && hostOnly !== 'localhost' && !hostOnly.includes('.')) {
      throw new Error(
        '代理地址格式不对（不带协议时要写主机名或 IP，如 1.2.3.4:8080；'
        + '内网短主机名请连协议一起写，如 http://proxy:8080）',
      );
    }
  }
  // 去掉结尾的斜杠（http://127.0.0.1:7890/ → http://127.0.0.1:7890）
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * 把地址里的认证信息（用户名 / 密码）拆出来。
 *
 * 为什么要拆：后台的输入框是**分开**的（主机 / 端口 / 用户名 / 密码）——
 * 代理服务商就是这么给的；而存起来仍然是一个完整 URL。
 */
function decodeUserPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function splitProxyCredentials(url: string | null): {
  base: string;
  username: string;
  hasPassword: boolean;
} {
  if (!url) return { base: '', username: '', hasPassword: false };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // ⚠ 解析失败时**绝不能**原样回传 url：它可能带 `user:pass@`，
    // 会被当成 base 下发到浏览器 / 写进日志。返回空 base 更安全。
    return { base: '', username: '', hasPassword: false };
  }
  const username = decodeUserPart(parsed.username);
  const hasPassword = parsed.password !== '';
  parsed.username = '';
  parsed.password = '';
  return {
    base: parsed.toString().replace(/\/+$/, ''),
    username,
    hasPassword,
  };
}

/**
 * 给基础地址拼上认证信息（用户名空 = 不带认证）。
 *
 * 用户名 / 密码都会做 URL 编码（里面有 @ / : / # 时不会把地址写坏）。
 * 密码为空时只写 `user@`，不要写成 `user:@`（多一个空密码分隔符）。
 */
export function buildProxyUrl(base: string, username: string, password: string): string {
  const { base: bare } = splitProxyCredentials(base);
  if (!username) return bare;
  const encodedUser = encodeURIComponent(username);
  const auth = password ? `${encodedUser}:${encodeURIComponent(password)}` : encodedUser;
  return bare.replace(/^([a-z][a-z0-9+.-]*:\/\/)/i, `$1${auth}@`);
}

/**
 * 把代理地址里的密码遮掉（只留主机:端口）。
 *
 * 用来写日志与显示在页面上 —— 代理地址里可能带账号密码，
 * 不能原样打进日志（采集日志是后台可下载的）。
 */
export function maskProxyUrl(url: string | null): string {
  if (!url) return '直连';
  try {
    const parsed = new URL(url);
    // 只有用户名没有密码时写 `user@`，别写成 `user:***@` 让人误以为密码在
    const displayUser = parsed.username ? decodeUserPart(parsed.username) : '';
    const user = displayUser
      ? `${displayUser}${parsed.password !== '' ? ':***' : ''}@`
      : '';
    return `${parsed.protocol}//${user}${parsed.host}`;
  } catch {
    return '（地址格式异常）';
  }
}
