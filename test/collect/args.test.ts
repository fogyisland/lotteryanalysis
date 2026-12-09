import { describe, it, expect } from 'vitest';
import { parseCollectArgs, DEFAULT_RECENT_DRAWS } from '../../src/lib/collect/args';

describe('parseCollectArgs', () => {
  it('无参数 → 最近 3 期，非 replay', () => {
    const args = parseCollectArgs([]);
    expect(args.maxDraws).toBe(DEFAULT_RECENT_DRAWS);
    expect(args.replay).toBe(false);
    expect(args.games).toBeNull();
    expect(args.jobId).toBeNull();
  });

  it('--recent=5 → 抓最近 5 期', () => {
    expect(parseCollectArgs(['--recent=5']).maxDraws).toBe(5);
  });

  it('--recent 非法（0 / 负数 / 非数字）→ 回退默认 3', () => {
    expect(parseCollectArgs(['--recent=0']).maxDraws).toBe(DEFAULT_RECENT_DRAWS);
    expect(parseCollectArgs(['--recent=-3']).maxDraws).toBe(DEFAULT_RECENT_DRAWS);
    expect(parseCollectArgs(['--recent=abc']).maxDraws).toBe(DEFAULT_RECENT_DRAWS);
  });

  it('--recent 小数 → 向下取整', () => {
    expect(parseCollectArgs(['--recent=5.9']).maxDraws).toBe(5);
  });

  it('--full → maxDraws 为 null（抓全量历史）', () => {
    const args = parseCollectArgs(['--game=ssq', '--full']);
    expect(args.maxDraws).toBeNull();
    expect(args.replay).toBe(false);
  });

  it('--full 与 --recent 同时出现时仍为全量', () => {
    expect(parseCollectArgs(['--recent=5', '--full']).maxDraws).toBeNull();
  });

  it('--replay → maxDraws 为 null 且 replay=true', () => {
    const args = parseCollectArgs(['--replay']);
    expect(args.maxDraws).toBeNull();
    expect(args.replay).toBe(true);
  });

  it('--game 解析为逗号分隔的彩种列表（去空白与空项）', () => {
    expect(parseCollectArgs(['--game=ssq,dlt']).games).toEqual(['ssq', 'dlt']);
    expect(parseCollectArgs(['--game= ssq , ,dlt ']).games).toEqual(['ssq', 'dlt']);
  });

  it('透传 --batch-id / --log-file / --job-id', () => {
    const args = parseCollectArgs([
      '--batch-id=b-1', '--log-file=data/raw/ssq/.log/x.log', '--job-id=j-1',
    ]);
    expect(args.batchId).toBe('b-1');
    expect(args.logFile).toBe('data/raw/ssq/.log/x.log');
    expect(args.jobId).toBe('j-1');
  });

  it('不传 --batch-id / --log-file 时生成默认值', () => {
    const args = parseCollectArgs(['--game=ssq']);
    expect(args.batchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(args.logFile).toMatch(/data[\\/]raw[\\/]\.log[\\/].+\.log$/);
  });
});
