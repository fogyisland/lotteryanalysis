// MCP server stdio 端到端冒烟：真实 spawn 子进程，走 JSON-RPC 握手、
// tools/list 与一次 tools/call，验证整条链路（env 加载 → SDK 注册 → DB 查询）。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert';
import type { NormalizedDraw } from '../../src/lib/sources/types';

function testSchema(): string {
  const p = resolve(process.cwd(), 'test', '.test-schema');
  if (!existsSync(p)) throw new Error('test/.test-schema missing');
  return (JSON.parse(readFileSync(p, 'utf8')) as { schema: string }).schema;
}

function drawFixture(): NormalizedDraw {
  return {
    gameCode: 'ssq', issue: '2026080', drawDate: '2026-08-20',
    numbersMain: ['1', '2', '3', '4', '5', '6'], numbersSpecial: ['9'],
    salesAmount: 100, poolAmount: 50, sourceRef: null,
    prizeTiers: [], winnerRegions: [],
  };
}

let child: ChildProcessWithoutNullStreams;
let buffer = '';
const pending = new Map<number, (value: Record<string, unknown>) => void>();

function send(msg: Record<string, unknown>): void {
  child.stdin.write(`${JSON.stringify(msg)}\n`);
}

function request(id: number, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`timeout waiting response id=${id}`)), 30_000);
    pending.set(id, (v) => {
      clearTimeout(timer);
      res(v);
    });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

beforeAll(async () => {
  // 隔离其他用例文件残留的数据（共享 schema，靠 TRUNCATE 保证顺序无关）
  await truncateAllTables(getTestPool());
  // 准备 1 期测试数据，让 tools/call 有真实查询可做
  await upsertGame(getTestPool(), { code: 'ssq', name: '双色球', source: 'zhcw' });
  await upsertDraws([drawFixture()]);

  const tsxCli = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  child = spawn(
    process.execPath,
    [tsxCli, join('src', 'scripts', 'mcp-server.ts')],
    {
      cwd: process.cwd(),
      // 注入测试 schema，防止子进程连到生产库（.env.local 不覆盖已存在的 env）
      env: { ...process.env, MYSQL_DATABASE: testSchema() },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const id = msg.id as number | undefined;
        if (id !== undefined && pending.has(id)) {
          pending.get(id)!(msg);
          pending.delete(id);
        }
      } catch {
        // 非 JSON 行（如启动日志混入）忽略
      }
    }
  });
}, 60_000);

afterAll(() => {
  child?.kill();
});

describe('lottery-mcp-server stdio 冒烟', () => {
  it('initialize 握手成功', async () => {
    const res = await request(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'smoke-test', version: '0.0.1' },
    });
    const result = res.result as { serverInfo: { name: string } };
    expect(result.serverInfo.name).toBe('lottery-mcp-server');
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }, 40_000);

  it('tools/list 返回 8 个 lottery_* 工具', async () => {
    const res = await request(2, 'tools/list');
    const result = res.result as { tools: Array<{ name: string }> };
    const names = result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'lottery_analyze_frequency',
      'lottery_get_draw',
      'lottery_get_jobs',
      'lottery_get_latest_draws',
      'lottery_list_games',
      'lottery_predict',
      'lottery_send_wecom_notification',
      'lottery_trigger_collection',
    ]);
  }, 40_000);

  it('tools/call lottery_list_games 查到 ssq', async () => {
    const res = await request(3, 'tools/call', {
      name: 'lottery_list_games',
      arguments: {},
    });
    const result = res.result as { content: Array<{ type: string; text: string }> };
    const data = JSON.parse(result.content[0]!.text) as Array<{ code: string; drawCount: number }>;
    expect(data).toHaveLength(1);
    expect(data[0]!.code).toBe('ssq');
    expect(data[0]!.drawCount).toBe(1);
  }, 40_000);

  it('tools/call 未知彩种返回 isError 而非崩溃', async () => {
    const res = await request(4, 'tools/call', {
      name: 'lottery_get_latest_draws',
      arguments: { game_code: 'nope' },
    });
    const result = res.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('未知彩种');
  }, 40_000);
});
