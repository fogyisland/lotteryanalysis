// src/lib/mcp/scopes.ts —— 令牌分级与工具归属。
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  PERSONAL_TOOLS,
  ADMIN_TOOLS,
  toolScope,
  resolveMcpScope,
  mcpTokensUnconfigured,
} from '../../src/lib/mcp/scopes';

const savedToken = process.env.MCP_TOKEN;
const savedAdmin = process.env.MCP_ADMIN_TOKEN;

beforeEach(() => {
  process.env.MCP_TOKEN = 'personal-abc';
  process.env.MCP_ADMIN_TOKEN = 'admin-xyz';
});

afterEach(() => {
  if (savedToken === undefined) delete process.env.MCP_TOKEN;
  else process.env.MCP_TOKEN = savedToken;
  if (savedAdmin === undefined) delete process.env.MCP_ADMIN_TOKEN;
  else process.env.MCP_ADMIN_TOKEN = savedAdmin;
});

describe('工具归属', () => {
  it('只读工具 → personal', () => {
    for (const name of PERSONAL_TOOLS) expect(toolScope(name)).toBe('personal');
  });

  it('服务器管理动作 → admin', () => {
    for (const name of ADMIN_TOOLS) expect(toolScope(name)).toBe('admin');
  });

  it('未知工具 → null', () => {
    expect(toolScope('nope')).toBeNull();
  });

  it('两级工具没有重叠，且合计 8 个', () => {
    const all = [...PERSONAL_TOOLS, ...ADMIN_TOOLS];
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(8);
  });
});

describe('令牌解析', () => {
  it('命中管理令牌 → admin', () => {
    expect(resolveMcpScope('Bearer admin-xyz')).toBe('admin');
  });

  it('命中个人令牌 → personal', () => {
    expect(resolveMcpScope('Bearer personal-abc')).toBe('personal');
  });

  it('大小写不敏感的 bearer 前缀也能认', () => {
    expect(resolveMcpScope('bearer admin-xyz')).toBe('admin');
  });

  it('不匹配 / 缺头 / 空 → null', () => {
    expect(resolveMcpScope('Bearer wrong')).toBeNull();
    expect(resolveMcpScope(null)).toBeNull();
    expect(resolveMcpScope('')).toBeNull();
    expect(resolveMcpScope('Bearer ')).toBeNull();
    expect(resolveMcpScope('Basic abc')).toBeNull();
  });

  it('两个令牌都没配 → unconfigured（端点应当 503）', () => {
    delete process.env.MCP_TOKEN;
    delete process.env.MCP_ADMIN_TOKEN;
    expect(mcpTokensUnconfigured()).toBe(true);
    expect(resolveMcpScope('Bearer whatever')).toBeNull();
  });

  it('只配一个 → 不算 unconfigured', () => {
    delete process.env.MCP_ADMIN_TOKEN;
    expect(mcpTokensUnconfigured()).toBe(false);
    expect(resolveMcpScope('Bearer personal-abc')).toBe('personal');
    expect(resolveMcpScope('Bearer admin-xyz')).toBeNull();
  });
});
