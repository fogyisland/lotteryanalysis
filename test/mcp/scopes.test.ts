// src/lib/mcp/scopes.ts —— 工具分级。
import { describe, it, expect } from 'vitest';
import { QUERY_TOOLS, MANAGE_TOOLS, toolScope } from '../../src/lib/mcp/scopes';

describe('工具归属', () => {
  it('查询级工具 → query', () => {
    for (const name of QUERY_TOOLS) expect(toolScope(name)).toBe('query');
  });

  it('服务器管理动作 → manage', () => {
    for (const name of MANAGE_TOOLS) expect(toolScope(name)).toBe('manage');
  });

  it('未知工具 → null', () => {
    expect(toolScope('nope')).toBeNull();
  });

  it('两级工具没有重叠，且合计 8 个', () => {
    const all = [...QUERY_TOOLS, ...MANAGE_TOOLS];
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(8);
  });

  it('管理级工具都带写副作用或服务器内部视图', () => {
    // 触发采集、查任务、发企微 —— 都属于服务器管理动作
    expect(MANAGE_TOOLS).toContain('lottery_trigger_collection');
    expect(MANAGE_TOOLS).toContain('lottery_get_jobs');
    expect(MANAGE_TOOLS).toContain('lottery_send_wecom_notification');
  });
});
