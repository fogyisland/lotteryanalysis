import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// app/lib/archive.ts 用 'import "server-only"' 标客户端误用，
// 但该模块只在 server runtime 里被引用（admin page 是 server component）。
// vitest 没有 Next 的 module alias，会卡在 resolve 阶段；
// 这里把它 mock 成空对象，让测试只命中 listArchives 自身的实现。
vi.mock('server-only', () => ({}));

import { mkdtempSync, writeFileSync, mkdirSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('listArchives', () => {
  let tmpDir: string;
  let origCwd: string;
  let origEnv: string | undefined;
  const GAME = 'ssq';

  beforeEach(() => {
    origCwd = process.cwd();
    origEnv = process.env.LOTTERY_RAW_ROOT;
    tmpDir = mkdtempSync(join(tmpdir(), 'lottery-archive-'));
    mkdirSync(join(tmpDir, GAME), { recursive: true });
    process.env.LOTTERY_RAW_ROOT = tmpDir;
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(origCwd);
    if (origEnv === undefined) delete process.env.LOTTERY_RAW_ROOT;
    else process.env.LOTTERY_RAW_ROOT = origEnv;
  });

  it('目录存在且有文件：返回按 mtime 倒序的文件列表', async () => {
    writeFileSync(join(tmpDir, GAME, '001.json'), 'a');
    // 把 001.json 的 mtime 调早，确保 002.json 的 mtime 更晚
    const earlier = new Date(Date.now() - 1000);
    utimesSync(join(tmpDir, GAME, '001.json'), earlier, earlier);
    writeFileSync(join(tmpDir, GAME, '002.json'), 'b');
    // app/lib/archive.ts 把 LOTTERY_RAW_ROOT 在模块顶层固化；
    // 每个 case 重新加载模块，让 beforeEach 设置的 tmpDir 真正生效
    vi.resetModules();
    const { listArchives } = await import('../app/lib/archive.js');
    const files = listArchives(GAME);
    expect(files.map(f => f.name)).toEqual(['002.json', '001.json']);
    expect(files[0]!.size).toBeGreaterThan(0);
    expect(files[0]!.mtime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('目录不存在：返回 []', async () => {
    rmSync(join(tmpDir, GAME), { recursive: true });
    expect(existsSync(join(tmpDir, GAME))).toBe(false);
    vi.resetModules();
    const { listArchives } = await import('../app/lib/archive.js');
    const files = listArchives(GAME);
    expect(files).toEqual([]);
  });
});
