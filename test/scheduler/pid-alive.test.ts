import { describe, it, expect, vi } from 'vitest';
import { pidAlive } from '../../src/lib/scheduler/pid-alive';

describe('pidAlive', () => {
  it('pid 为 null → false', () => {
    expect(pidAlive(null)).toBe(false);
  });

  it('process.kill 不抛 → true', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true as never);
    expect(pidAlive(123)).toBe(true);
  });

  it('process.kill 抛 ESRCH → false', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('no such process') as NodeJS.ErrnoException;
      e.code = 'ESRCH';
      throw e;
    });
    expect(pidAlive(123)).toBe(false);
  });

  it('process.kill 抛 EPERM → true（保守，避免误杀）', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('eperm') as NodeJS.ErrnoException;
      e.code = 'EPERM';
      throw e;
    });
    expect(pidAlive(123)).toBe(true);
  });

  it('process.kill 抛其他错误 → true（保守）', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('random');
    });
    expect(pidAlive(123)).toBe(true);
  });

  it('afterEach 还原', () => {
    vi.restoreAllMocks();
    // 进程自己活着
    expect(pidAlive(process.pid)).toBe(true);
  });
});