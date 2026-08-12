import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRaw, loadRaw, rawRef, RAW_ROOT } from '../../src/lib/archive.js';

describe('archive batch 支持', () => {
  let originalCwd: string;
  let tmp: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'archive-batch-'));
    process.chdir(tmp);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('不传 batchId 时维持旧路径 data/raw/{game}/{page}.json', () => {
    const path = saveRaw('ssq', 1, { foo: 1 });
    expect(path).toBe(join('data', 'raw', 'ssq', '1.json'));
    expect(loadRaw('ssq', 1)).toEqual({ foo: 1 });
    expect(rawRef('ssq', 1)).toBe(path);
  });

  it('传 batchId 时写 data/raw/{game}/{batchId}/{page}.json', () => {
    const path = saveRaw('ssq', 1, { foo: 1 }, { batchId: 'b9c2' });
    expect(path).toBe(join('data', 'raw', 'ssq', 'b9c2', '1.json'));
    expect(loadRaw('ssq', 1, { batchId: 'b9c2' })).toEqual({ foo: 1 });
    expect(rawRef('ssq', 1, { batchId: 'b9c2' })).toBe(path);
  });

  it('batchId 与 legacy 路径互不干扰', () => {
    saveRaw('ssq', 1, { foo: 'legacy' });
    saveRaw('ssq', 1, { foo: 'batch' }, { batchId: 'b9c2' });
    expect(loadRaw('ssq', 1)).toEqual({ foo: 'legacy' });
    expect(loadRaw('ssq', 1, { batchId: 'b9c2' })).toEqual({ foo: 'batch' });
  });
});