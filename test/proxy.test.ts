// test/proxy.test.ts
//
// 抓取代理：地址解析 + 设置读写 + **真的把请求送进代理**。
//
// 为什么要有这一组：代理是「配了不等于能用」的东西 ——
// 协议写错、端口没监听、代理自己也出不去，表现都是「采集失败」，
// 很难定位。所以这里用一个本地假代理真跑一遍请求，证明链路是通的。
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import {
  fetchJson, fetchExternal, setFetchProxy, getFetchProxy, closeFetchProxy,
  setProxyScopes, getProxyScopes, describeFetchError, isProxyAuthFailure,
} from '../src/lib/http.js';
import { normalizeProxyUrl, maskProxyUrl, PROXY_ENV_VAR, splitProxyCredentials, buildProxyUrl } from '../src/lib/proxy.js';

describe('代理地址解析', () => {
  it('空值 → null（直连）', () => {
    expect(normalizeProxyUrl(null)).toBeNull();
    expect(normalizeProxyUrl(undefined)).toBeNull();
    expect(normalizeProxyUrl('')).toBeNull();
    expect(normalizeProxyUrl('   ')).toBeNull();
  });

  it('http / https 都接受，结尾斜杠去掉', () => {
    expect(normalizeProxyUrl('http://127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(normalizeProxyUrl('http://127.0.0.1:7890/')).toBe('http://127.0.0.1:7890');
    expect(normalizeProxyUrl('https://proxy.example.com:8443')).toBe('https://proxy.example.com:8443');
    // 默认端口会被 URL 规范化掉（443 是 https 的默认端口）
    expect(normalizeProxyUrl('https://proxy.example.com:443')).toBe('https://proxy.example.com');
  });

  it('没写协议就补 http://（服务商给的是「主机 + 端口」）', () => {
    expect(normalizeProxyUrl('1.2.3.4:8080')).toBe('http://1.2.3.4:8080');
    expect(normalizeProxyUrl('proxy.example.com')).toBe('http://proxy.example.com');
    // ⚠ 'localhost:7890' 里的 "localhost:" **不是**协议（没有 //）
    expect(normalizeProxyUrl('localhost:7890')).toBe('http://localhost:7890');
  });

  it('认证信息能拆开 / 拼回去', () => {
    const split = splitProxyCredentials('http://alice:secret@1.2.3.4:8080');
    expect(split.base).toBe('http://1.2.3.4:8080');
    expect(split.username).toBe('alice');
    expect(split.hasPassword).toBe(true);

    expect(buildProxyUrl('http://1.2.3.4:8080', 'alice', 'secret'))
      .toBe('http://alice:secret@1.2.3.4:8080');
    // 用户名空 = 不带认证
    expect(buildProxyUrl('http://1.2.3.4:8080', '', 'secret')).toBe('http://1.2.3.4:8080');
  });

  it('用户名密码里的特殊字符会做 URL 编码（不会把地址写坏）', () => {
    const url = buildProxyUrl('http://1.2.3.4:8080', 'a@b', 'p:/#ss');
    expect(url).toBe('http://a%40b:p%3A%2F%23ss@1.2.3.4:8080');
    // 拆回来还是原样
    const parsed = new URL(url);
    expect(decodeURIComponent(parsed.username)).toBe('a@b');
    expect(decodeURIComponent(parsed.password)).toBe('p:/#ss');
  });

  it('带账号密码的地址原样保留（要能认证代理）', () => {
    expect(normalizeProxyUrl('http://user:pass@127.0.0.1:7890'))
      .toBe('http://user:pass@127.0.0.1:7890');
  });

  it('格式不对 → 报错并说清楚', () => {
    expect(() => normalizeProxyUrl('不是地址')).toThrow(/格式/);
    expect(() => normalizeProxyUrl('代理')).toThrow(/格式/);
    expect(() => normalizeProxyUrl('http://')).toThrow();
  });

  it('socks5 明确拒绝并说明为什么（Node 的 fetch 只支持 HTTP 代理）', () => {
    expect(() => normalizeProxyUrl('socks5://127.0.0.1:1080')).toThrow(/只支持/);
  });

  it('遮罩：密码不外泄', () => {
    expect(maskProxyUrl('http://user:secret@127.0.0.1:7890')).toBe('http://user:***@127.0.0.1:7890');
    expect(maskProxyUrl('http://127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(maskProxyUrl(null)).toBe('直连');
    // 只有用户名没有密码 → 不要写成 user:***@ 让人以为密码在
    expect(maskProxyUrl('http://user@127.0.0.1:7890')).toBe('http://user@127.0.0.1:7890');
    // 用户名里的 URL 编码在展示时解码（仍是可读的账号，不是 %40）
    expect(maskProxyUrl('http://a%40b:secret@127.0.0.1:7890')).toBe('http://a@b:***@127.0.0.1:7890');
  });

  it('解析失败 / 非法百分号编码时不回传带密码的原串', () => {
    // URL 解析失败 → 空 base，绝不把 user:secret@ 原样透出
    expect(splitProxyCredentials('http://user:secret@')).toEqual({
      base: '',
      username: '',
      hasPassword: false,
    });
    // 用户名里的 % 编码不合法 → 用户名退回原值（不抛错），base 仍剥离认证
    const split = splitProxyCredentials('http://us%zzer:secret@1.2.3.4:8080');
    expect(split.base).toBe('http://1.2.3.4:8080');
    expect(split.username).toBe('us%zzer');
    expect(split.hasPassword).toBe(true);
  });

  it('无协议的 IPv6 地址也能识别', () => {
    expect(normalizeProxyUrl('[::1]:8080')).toBe('http://[::1]:8080');
    expect(normalizeProxyUrl('[2001:db8::1]:8080')).toBe('http://[2001:db8::1]:8080');
  });

  it('空密码不拼出 user:@', () => {
    expect(buildProxyUrl('http://1.2.3.4:8080', 'alice', '')).toBe('http://alice@1.2.3.4:8080');
  });
});

describe('describeFetchError 展开嵌套错误', () => {
  it('AggregateError 会带上每个子错误', () => {
    const err = new AggregateError([new Error('connect ECONNREFUSED'), new Error('connect ETIMEDOUT')], 'outer');
    const text = describeFetchError(err);
    expect(text).toContain('outer');
    expect(text).toContain('connect ECONNREFUSED');
    expect(text).toContain('connect ETIMEDOUT');
  });

  it('非 Error 对象也能取出 message / code', () => {
    expect(describeFetchError({ message: 'boom', code: 'E_BOOM' })).toBe('boom');
    expect(describeFetchError({ code: 'ECONNRESET' })).toBe('ECONNRESET');
  });

  it('普通错误 407 的识别只认代理语境', () => {
    expect(isProxyAuthFailure(new Error('Proxy response (407) !== 200 when HTTP Tunneling'))).toBe(true);
    // 业务错误里恰好带 (407) 不应被当成代理认证失败
    expect(isProxyAuthFailure(new Error('期号 2026407 不存在'))).toBe(false);
  });
});

describe('代理的生效与回落', () => {
  const savedEnv = process.env[PROXY_ENV_VAR];

  beforeEach(() => {
    delete process.env[PROXY_ENV_VAR];
    setFetchProxy(null);
  });

  afterEach(async () => {
    if (savedEnv === undefined) delete process.env[PROXY_ENV_VAR];
    else process.env[PROXY_ENV_VAR] = savedEnv;
    await closeFetchProxy();
    setFetchProxy(null);
  });

  it('默认直连', () => {
    expect(getFetchProxy()).toBeNull();
  });

  it('显式设置优先于环境变量', () => {
    process.env[PROXY_ENV_VAR] = 'http://127.0.0.1:1111';
    setFetchProxy('http://127.0.0.1:2222');
    expect(getFetchProxy()).toBe('http://127.0.0.1:2222');
  });

  it('没有显式设置时用环境变量', () => {
    process.env[PROXY_ENV_VAR] = 'http://127.0.0.1:1111';
    expect(getFetchProxy()).toBe('http://127.0.0.1:1111');
  });

  it('环境变量写坏了 → 按直连处理，不能让采集崩掉', () => {
    process.env[PROXY_ENV_VAR] = '不是地址';
    expect(getFetchProxy()).toBeNull();
  });
});

describe('请求真的走代理', () => {
  let server: Server;
  let proxyUrl: string;
  let connectTarget: string | null = null;
  let proxyAuthHeader: string | undefined;

  beforeEach(async () => {
    connectTarget = null;
    proxyAuthHeader = undefined;
    // 一个最小可用的 HTTP 代理：支持 CONNECT 隧道（undici 的 ProxyAgent
    // 一律用 CONNECT），握手成功后回一个固定 JSON。
    server = createServer();
    server.on('connect', (req, clientSocket) => {
      connectTarget = req.url ?? null;
      proxyAuthHeader = req.headers['proxy-authorization'];
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      clientSocket.on('data', () => {
        const body = JSON.stringify({ ok: true, via: 'proxy' });
        clientSocket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
          + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        );
        clientSocket.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    proxyUrl = `http://127.0.0.1:${port}`;
    setFetchProxy(null);
  });

  afterEach(async () => {
    await closeFetchProxy();
    setFetchProxy(null);
    setProxyScopes(['collect']);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('配了代理 → 请求发到代理而不是目标站', async () => {
    setFetchProxy(proxyUrl);
    const payload = await fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1);
    expect(payload).toEqual({ ok: true, via: 'proxy' });
    // 代理收到的是 CONNECT 目标（host:port）—— 说明请求确实走了代理
    expect(connectTarget).toBe('example.invalid:80');
  });

  it('远程代理 + 账号密码 → 代理收到 proxy-authorization 头', async () => {
    // 「远程代理（有公网 IP）+ 用户名密码」是实际部署里最常见的形式：
    // 地址里的用户名密码必须变成 proxy-authorization 头，否则代理会拒绝。
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    setFetchProxy(`http://alice:secret@127.0.0.1:${port}`);
    const payload = await fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1);
    expect(payload).toEqual({ ok: true, via: 'proxy' });
    expect(proxyAuthHeader).toBe(
      `Basic ${Buffer.from('alice:secret').toString('base64')}`,
    );
  });

  it('没配代理 → 走直连（不经过代理）', async () => {
    setFetchProxy(null);
    // 直连 example.invalid 必然失败 → 抛错（说明没有走代理）
    await expect(
      fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1),
    ).rejects.toThrow(/抓取失败/);
    expect(connectTarget).toBeNull();
  });

  it('只勾了「企业微信」→ 采集直连、通知走代理', async () => {
    // 这就是「代理范围」的意义：代理只对某些目标有用，
    // 别的走直连更快（也不至于把通知拖慢）。
    setFetchProxy(proxyUrl);
    setProxyScopes(['wecom']);

    // 采集（没勾）→ 直连 → example.invalid 连不上 → 抛错
    await expect(
      fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1, 'collect'),
    ).rejects.toThrow(/抓取失败/);
    expect(connectTarget).toBeNull();

    // 通知（勾了）→ 走代理 → 拿到假代理的响应
    const res = await fetchExternal('http://example.invalid/hook', { method: 'POST' }, 'wecom');
    expect(res.ok).toBe(true);
    expect(connectTarget).toBe('example.invalid:80');
  });

  it('勾了「采集」→ 采集走代理', async () => {
    setFetchProxy(proxyUrl);
    setProxyScopes(['collect']);
    const payload = await fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1, 'collect');
    expect(payload).toEqual({ ok: true, via: 'proxy' });
    expect(connectTarget).toBe('example.invalid:80');
  });
});

describe('代理认证失败（407）能看出原因', () => {
  let server: Server;

  beforeEach(async () => {
    // 一个回 407 的假代理：模拟「用户名/密码不对」时 gost 等代理的真实响应。
    server = createServer();
    server.on('connect', (_req, clientSocket) => {
      clientSocket.write(
        'HTTP/1.1 407 Proxy Authentication Required\r\n'
        + 'Proxy-Authenticate: Basic realm="gost"\r\n'
        + 'Content-Length: 0\r\n\r\n',
      );
      clientSocket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    setFetchProxy(null);
  });

  afterEach(async () => {
    await closeFetchProxy();
    setFetchProxy(null);
    setProxyScopes(['collect']);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('fetchJson 的错误信息里带出 undici 的嵌套原因，并能识别 407', async () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    setFetchProxy(`http://alice:wrong@127.0.0.1:${port}`);
    const error = await fetchJson('https://example.invalid/api/data', 'https://example.invalid/', 1)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    // 以前只显示「fetch failed」，看不到是 407 认证失败
    expect((error as Error).message).toMatch(/Proxy response \(407\)/);
    expect(isProxyAuthFailure(error)).toBe(true);
    expect(describeFetchError(error)).toContain('fetch failed');
  });
});
