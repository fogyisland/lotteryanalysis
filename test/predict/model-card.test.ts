// 「模型与训练记录」卡片的渲染 + 训练记录查询。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import ModelTrainingCard from '../../app/components/ModelTrainingCard';
import { listTrainJobsForGame } from '../../src/lib/train/db';
import type { ModelTrainingMeta } from '../../src/lib/predict/types';
import type { TrainJob } from '../../src/lib/train/db';

const meta: ModelTrainingMeta = {
  gameCode: 'ssq',
  version: '20261211-113414-manual',
  trainedAt: '2026-12-11T11:34:14.000Z',
  epochs: 100,
  batchSize: 32,
  finalLoss: 0.4611,
  dataSnapshot: '2026142@2026-12-10',
  trainDraws: 3519,
};

function job(overrides: Partial<TrainJob> = {}): TrainJob {
  return {
    id: 1,
    jobUuid: 'job-1',
    gameCode: 'ssq',
    scope: 'single',
    status: 'done',
    triggerUserId: 1,
    startedAt: '2026-12-11 11:34:00',
    finishedAt: '2026-12-11 11:40:00',
    pid: null,
    logPath: 'data/raw/train/.log/job-1.log',
    exitCode: 0,
    error: null,
    options: { epochs: 100, batchSize: 32 },
    finalLoss: 0.4611,
    artifactVersion: '20261211-113414-manual',
    dataSnapshot: '2026142@2026-12-10',
    trainDraws: 3519,
    planCode: null,
    ...overrides,
  };
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('模型与训练记录卡片', () => {
  it('有模型时展示版本、轮数、loss 与数据快照', () => {
    const html = renderToString(createElement(ModelTrainingCard, {
      gameCode: 'ssq',
      gameName: '双色球',
      current: meta,
      jobs: [job()],
    }));
    expect(html).toContain('模型与训练记录');
    expect(html).toContain('20261211-113414-manual');
    // React SSR 会在表达式与文本之间插 `<!-- -->`，断言不要跨越表达式边界
    expect(html).toContain('轮');
    expect(html).toContain('0.4611');
    expect(html).toContain('2026142 期');
    expect(html).toContain('已完成');
  });

  it('没有模型时说明深度学习分支按均匀分布参与', () => {
    const html = renderToString(createElement(ModelTrainingCard, {
      gameCode: 'ssq',
      gameName: '双色球',
      current: null,
      jobs: [],
    }));
    expect(html).toContain('均匀分布');
    expect(html).toContain('没有生效的深度学习模型');
    // 没有训练记录就不渲染表格（底部那段说明里也会提到「最终损失」，所以查表格而不是查词）
    expect(html).not.toContain('<table');
  });

  it('训练记录表里出现失败状态与缺失值', () => {
    const html = renderToString(createElement(ModelTrainingCard, {
      gameCode: 'ssq',
      gameName: '双色球',
      current: null,
      jobs: [job({ status: 'failed', finalLoss: null, artifactVersion: null, dataSnapshot: null })],
    }));
    expect(html).toContain('失败');
    expect(html).toContain('—');
  });
});

describe('按彩种查训练记录', () => {
  it('只返回该彩种的记录，新的在前', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO model_train_jobs (job_uuid, game_code, scope, status, started_at, log_path, options, final_loss, artifact_version, data_snapshot, train_draws)
       VALUES ('a', 'ssq', 'single', 'done', '2026-01-02 10:00:00', 'l/a.log', '{}', 0.5, 'v-a', 'iss-a@2026-01-01', 3519),
              ('b', 'ssq', 'single', 'done', '2026-01-01 10:00:00', 'l/b.log', '{}', 0.6, 'v-b', 'iss-b@2025-12-31', 3400),
              ('c', 'dlt', 'single', 'done', '2026-01-03 10:00:00', 'l/c.log', '{}', 0.7, 'v-c', 'iss-c@2026-01-02', 1945)`,
    );

    const jobs = await listTrainJobsForGame('ssq', 10, pool);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.jobUuid).toBe('a');
    expect(jobs[0]!.finalLoss).toBe(0.5);
    expect(jobs[0]!.artifactVersion).toBe('v-a');
    expect(jobs[0]!.dataSnapshot).toBe('iss-a@2026-01-01');
    expect(jobs[0]!.trainDraws).toBe(3519);
    expect(jobs[1]!.jobUuid).toBe('b');
    expect(jobs[1]!.trainDraws).toBe(3400);
  });
});
