import { describe, expect, it } from 'vitest';
import { parseTrainArgs, TrainArgsError } from '../../src/lib/train/args';

describe('parseTrainArgs', () => {
  it('解析位置参数形式的彩种', () => {
    expect(parseTrainArgs(['ssq'])).toMatchObject({
      gameCode: 'ssq', all: false, epochs: null, batchSize: null, jobId: null, logFile: null,
      allowSlowBackend: false,
    });
  });

  it('解析 --game / --epochs / --batch-size / --job-id / --log-file', () => {
    const args = parseTrainArgs([
      '--game=dlt',
      '--epochs=50',
      '--batch-size=16',
      '--job-id=uuid-1',
      '--log-file=data/raw/train.log',
    ]);
    expect(args).toEqual({
      gameCode: 'dlt',
      all: false,
      epochs: 50,
      batchSize: 16,
      jobId: 'uuid-1',
      logFile: 'data/raw/train.log',
      allowSlowBackend: false,
      zone: 'main',
    });
  });

  it('--zone 缺省主号区，special 可显式指定', () => {
    expect(parseTrainArgs(['ssq']).zone).toBe('main');
    expect(parseTrainArgs(['ssq', '--zone=special']).zone).toBe('special');
    expect(parseTrainArgs(['--game=ssq', '--zone=main']).zone).toBe('main');
  });

  it('拒绝非法的 --zone', () => {
    expect(() => parseTrainArgs(['ssq', '--zone=blue'])).toThrow(TrainArgsError);
    expect(() => parseTrainArgs(['ssq', '--zone='])).toThrow(TrainArgsError);
    expect(() => parseTrainArgs(['ssq', '--zone'])).toThrow(TrainArgsError);
  });

  it('--allow-slow-backend 显式允许在慢后端上训练', () => {
    expect(parseTrainArgs(['ssq', '--allow-slow-backend']).allowSlowBackend).toBe(true);
  });

  it('支持 --all', () => {
    expect(parseTrainArgs(['--all']).all).toBe(true);
  });

  it('--all 与单彩种互斥', () => {
    expect(() => parseTrainArgs(['--all', 'ssq'])).toThrow(TrainArgsError);
  });

  it('拒绝越界的 epochs', () => {
    expect(() => parseTrainArgs(['ssq', '--epochs=0'])).toThrow(TrainArgsError);
    expect(() => parseTrainArgs(['ssq', '--epochs=501'])).toThrow(TrainArgsError);
    expect(() => parseTrainArgs(['ssq', '--epochs=1.5'])).toThrow(TrainArgsError);
  });

  it('拒绝未知参数与多余的位置参数', () => {
    expect(() => parseTrainArgs(['ssq', '--nope=1'])).toThrow(TrainArgsError);
    expect(() => parseTrainArgs(['ssq', 'dlt'])).toThrow(TrainArgsError);
  });
});
