import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRaw, loadRaw, rawRef } from '../src/lib/archive.js';
import { rawPath } from '../src/lib/paths.js';

describe('archive', () => {
  let originalCwd: string;
  let tmp: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'archive-'));
    process.chdir(tmp);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('saveRaw 落盘 + loadRaw 回读', () => {
    const data = { foo: 1, bar: [1, 2, 3] };
    const path = saveRaw('ssq', 1, data);
    expect(existsSync(path)).toBe(true);
    expect(loadRaw('ssq', 1)).toEqual(data);
  });

  it('loadRaw 缺文件 → null', () => {
    expect(loadRaw('missing', 99)).toBeNull();
  });

  it('rawRef 返回采集根目录下的相对路径', () => {
    expect(rawRef('ssq', 1)).toBe(join(rawPath(), 'ssq', '1.json'));
  });

  it('同一 page 二次 saveRaw 覆盖', () => {
    saveRaw('ssq', 1, { v: 1 });
    saveRaw('ssq', 1, { v: 2 });
    expect(loadRaw('ssq', 1)).toEqual({ v: 2 });
  });
});