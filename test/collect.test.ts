// test/collect.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SOURCES } from '../src/lib/sources/registry.js';
import { openDb } from '../src/lib/db/client.js';
import { upsertGame, upsertDraws, countDraws } from '../src/lib/db/upsert.js';

describe('collect --replay 端到端', () => {
  let originalCwd: string;
  let tmp: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'collect-'));
    process.chdir(tmp);
    // 把 pl3 的 page 1 fixture 拷进 data/raw/pl3/1.json：sporttery 接口空响应。
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(
      join('data', 'raw', 'pl3', '1.json'),
      JSON.stringify({ value: { list: [] } }),
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('replay 遇到空响应立即终止，DB 0 条', async () => {
    const pl3 = SOURCES.find((s) => s.code === 'pl3')!;
    const draws = [];
    for await (const d of pl3.fetchAll({ replay: true })) draws.push(d);
    expect(draws).toEqual([]);

    const db = openDb(':memory:');
    upsertGame(db, { code: 'pl3', name: '排列3', source: 'sporttery' });
    upsertDraws(db, draws);
    expect(countDraws(db, 'pl3')).toBe(0);
  });
});
