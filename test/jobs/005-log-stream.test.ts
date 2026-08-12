import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLogFrom, assertLogPathSafe, tailLog } from '../../src/lib/jobs/log-stream';

// Brief's test fixture uses mkdtempSync(tmpdir(), ...) which yields paths outside
// data/raw/. assertLogPathSafe (by design) rejects those. To exercise readLogFrom
// with real file IO, create the tmp dir under <cwd>/data/raw/.
const rawRoot = join(process.cwd(), 'data', 'raw');
let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(rawRoot, 'log-stream-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('readLogFrom', () => {
  it('从 byte 0 读取整个文件', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: 'hello\nworld\n', newOffset: 12, fileExists: true });
  });

  it('从中间 offset 读取剩余内容', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 6);
    expect(r).toEqual({ content: 'world\n', newOffset: 12, fileExists: true });
  });

  it('文件不存在 → fileExists:false、content 空、newOffset 等于 from', async () => {
    const path = join(tmp, 'nope.log');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: '', newOffset: 0, fileExists: false });
  });

  it('from 越界（> fileSize）→ content 空、newOffset 等于 fileSize', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'short', 'utf8'); // 5 bytes
    const r = await readLogFrom(path, 999);
    expect(r).toEqual({ content: '', newOffset: 5, fileExists: true });
  });

  it('调用 assertLogPathSafe 拒绝越界路径', () => {
    expect(() => assertLogPathSafe('../etc/passwd')).toThrow();
    expect(() => assertLogPathSafe('/etc/passwd')).toThrow();
  });

  it('接受 data/raw/ 内的相对路径', () => {
    expect(() => assertLogPathSafe('data/raw/foo/.log/x.log')).not.toThrow();
  });

  it('拒绝前缀相似但不是 data/raw/ 子路径', () => {
    expect(() => assertLogPathSafe('data/rawX/foo.log')).toThrow();
  });
});

describe('tailLog', () => {
  it('起始读 + 后续 append 触发 onChunk 调用，按写入顺序', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'line1\n', 'utf8'); // 6 bytes

    const chunks: string[] = [];
    let stop = false;

    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => stop,
    });

    // 等 1-2 个 tick 让初始内容进 chunks
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line2\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line3\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    stop = true;
    await tail;

    expect(chunks.join('')).toBe('line1\nline2\nline3\n');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
  });

  it('shouldStop=true 时退出（不 hang）', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'x', 'utf8');
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 1,
      pollIntervalMs: 50,
      onChunk: () => {},
      shouldStop: () => Date.now() - start > 200,
    });
    await tail;
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('文件不存在时轮询直到出现，再 onChunk', async () => {
    const path = join(tmp, 'late.log');
    const chunks: string[] = [];
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => chunks.length >= 1 && chunks[chunks.length - 1] === 'late\n',
    });
    // 等 80ms 后写入
    setTimeout(() => writeFileSync(path, 'late\n', 'utf8'), 80);
    await tail;
    expect(chunks.join('')).toBe('late\n');
  });

  it('pollIntervalMs 自定义 + onHeartbeat 触发时机', async () => {
    const path = join(tmp, 'hb.log');
    writeFileSync(path, '', 'utf8');
    const heartbeats: number[] = [];
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 20,
      heartbeatIntervalMs: 20,
      onChunk: () => {},
      onHeartbeat: () => heartbeats.push(Date.now() - start),
      shouldStop: () => heartbeats.length >= 2,
    });
    await tail;
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  });
});
