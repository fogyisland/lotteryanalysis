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
  fetchJson, setFetchProxy, getFetchProxy, closeFetchProxy,
} from '../src/lib/http.js';
import { normalizeProxyUrl, maskProxyUrl, PROXY_ENV_VAR } from '../src/lib/proxy.js';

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

  it('带账号密码的地址原样保留（要能认证代理）', () => {
    expect(normalizeProxyUrl('http://user:pass@127.0.0.1:7890'))
      .toBe('http://user:pass@127.0.0.1:7890');
  });

  it('格式不对 → 报错并说清楚', () => {
    expect(() => normalizeProxyUrl('127.0.0.1:7890')).toThrow(/格式/);
  });

  it('socks5 明确拒绝并说明为什么（Node 的 fetch 只支持 HTTP 代理）', () => {
    expect(() => normalizeProxyUrl('socks5://127.0.0.1:1080')).toThrow(/只支持/);
  });

  it('遮罩：密码不外泄', () => {
    expect(maskProxyUrl('http://user:secret@127.0.0.1:7890')).toBe('http://user:***@127.0.0.1:7890');
    expect(maskProxyUrl('http://127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(maskProxyUrl(null)).toBe('直连');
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

  beforeEach(async () => {
    connectTarget = null;
    // 一个最小可用的 HTTP 代理：支持 CONNECT 隧道（undici 的 ProxyAgent
    // 一律用 CONNECT），握手成功后回一个固定 JSON。
    server = createServer();
    server.on('connect', (req, clientSocket) => {
      connectTarget = req.url ?? null;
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('配了代理 → 请求发到代理而不是目标站', async () => {
    setFetchProxy(proxyUrl);
    const payload = await fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1);
    expect(payload).toEqual({ ok: true, via: 'proxy' });
    // 代理收到的是 CONNECT 目标（host:port）—— 说明请求确实走了代理
    expect(connectTarget).toBe('example.invalid:80');
  });

  it('没配代理 → 走直连（不经过代理）', async () => {
    setFetchProxy(null);
    // 直连 example.invalid 必然失败 → 抛错（说明没有走代理）
    await expect(
      fetchJson('http://example.invalid/api/data', 'http://example.invalid/', 1),
    ).rejects.toThrow(/抓取失败/);
    expect(connectTarget).toBeNull();
  });
});
