// test/predict/version-eval.test.ts
//
// 模型版本评测：记录 → 开奖后回填命中与校准分 → 排行榜 → 保留策略。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

// 评测时用到的「当前模型」在磁盘上并不存在（仓库里不提交权重）。
// 这里把 listUsableModels 换成固定返回当前模型，好让记录路径可测；
// 当前模型走的是传入的 logits，不会真的去读 modelPath。
vi.mock('../../src/lib/predict/model-versions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/predict/model-versions')>();
  return {
    ...actual,
    listUsableModels: vi.fn(() => [
      {
        version: 'current',
        isCurrent: true,
        modelPath: '/nonexistent/model.json',
        label: '当前模型',
      },
    ]),
  };
});

const MODELS_DIR = path.join(process.cwd(), 'data', 'models');

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  await pool.query(`INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`);
});

async function insertDraw(
  issue: string,
  drawDate: string,
  main: number[],
  special: number[],
  fetchedAt: string,
): Promise<void> {
  await getTestPool().query(
    `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES('ssq', ?, ?, ?, ?, ?)`,
    [issue, drawDate, JSON.stringify(main), JSON.stringify(special), fetchedAt],
  );
}

describe('Brier 校准分', () => {
  it('完全命中时为 0', async () => {
    const { brierScore } = await import('../../src/lib/predict/version-eval');
    // 概率全压在 1、2 上，且实际就是 1、2 → 误差为 0
    const probs = [1, 1, 0, 0];
    expect(brierScore(probs, [1, 2], 1)).toBeCloseTo(0, 10);
  });

  it('均匀分布给出一个可预期的分数', async () => {
    const { brierScore } = await import('../../src/lib/predict/version-eval');
    // 4 个号码，每个 0.25；实际开出 2 个
    // → (0.25-1)²×2 + (0.25-0)²×2 = 1.25，除以 4 = 0.3125
    const probs = [0.25, 0.25, 0.25, 0.25];
    expect(brierScore(probs, [1, 2], 1)).toBeCloseTo(0.3125, 10);
  });

  it('号码下界是 0 时，概率位置 0 对应号码 0', async () => {
    const { brierScore } = await import('../../src/lib/predict/version-eval');
    // 数字型彩种：位置 0 ↔ 号码 0，位置 1 ↔ 号码 1。
    // 实际只开出号码 0：位置 0 误差 0，位置 1 误差 1 → 0.5。
    // 若错按 1 起算（位置 0 ↔ 号码 1），这里会算成 0 —— 值不同才能测出偏移。
    const probs = [1, 0];
    expect(brierScore(probs, [0], 0)).toBeCloseTo(0, 10);
    expect(brierScore(probs, [1], 0)).toBeCloseTo(1, 10);
  });

  it('概率为空时返回 null（没法算）', async () => {
    const { brierScore } = await import('../../src/lib/predict/version-eval');
    expect(brierScore([], [1, 2], 1)).toBeNull();
  });
});

describe('模型版本评测', () => {
  it('记录预测 → 开奖后回填命中与特别号命中', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions, getModelLeaderboard } =
      await import('../../src/lib/predict/version-eval');

    // 预测发生在开奖之前
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks)
       VALUES('ssq', 'v-old', 0, '2026-01-01 00:00:00', ?, ?)`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]]), JSON.stringify([9])],
    );

    // 预测之后的第一期开奖：主号命中 1、2、3 → 3 个；特别号 9 命中
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 20, 21, 22], [9], '2026-01-02 00:00:00');

    const scored = await evaluatePendingPredictions(pool, 'ssq');
    expect(scored).toBe(1);

    const [rows] = await pool.query(
      `SELECT issue, hits, special_hit, scored_at FROM model_predictions WHERE version='v-old'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026001',
      hits: 3,
      special_hit: 1,
    });

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({ version: 'v-old', samples: 1, avgHits: 3, specialHits: 1 });
    // 老记录没有概率分布 → 没有校准分
    expect(board[0]!.avgBrier).toBeNull();
  });

  it('还没开奖的预测不打分', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');

    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos)
       VALUES('ssq', 'v-fresh', '2026-06-01 00:00:00', ?)`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]])],
    );
    // 只有更早的期，预测之后没有新开奖
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 4, 5, 6], [7], '2026-01-02 00:00:00');

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(0);
  });

  it('概率分布形状对不上的老记录 → 不算 Brier，也不中断整批评测', async () => {
    // 现场事故：福彩3D 原来是袋模型（概率长度 10），现在按位建模（3 位 × 10 = 30）。
    // 老记录的概率长度 10 → 10/3 不是整数 → 索引越界 → brier = NaN →
    // 写库报「Unknown column 'NaN' in 'field list'」→ **整批评测中断**，
    // 侧栏的「最近一期各版本预测 / 命中 / Brier」从此不再更新。
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await pool.query(`INSERT INTO games(code, name, source) VALUES('3d','福彩3D','cwl')`);

    // 老袋模型的概率长度 10（不是 3×10）
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos, probabilities)
       VALUES('3d', 'v-old-bag', '2026-01-01 00:00:00', ?, ?)`,
      [JSON.stringify([[1, 2, 3]]), JSON.stringify(new Array(10).fill(0.1))],
    );
    // insertDraw 固定写 ssq，这里直接给 3d 插一期开奖
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES('3d', '2026001', '2026-01-01', ?, '[]', '2026-01-02 00:00:00')`,
      [JSON.stringify([1, 2, 3])],
    );

    // 不抛异常，且这条记录仍被评上分（命中数照常回填）
    await expect(evaluatePendingPredictions(pool, '3d')).resolves.toBe(1);

    const [rows] = await pool.query(
      `SELECT hits, brier FROM model_predictions WHERE version='v-old-bag'`,
    );
    const row = (rows as Array<Record<string, unknown>>)[0]!;
    expect(Number(row.hits)).toBe(3);
    // 形状对不上 → Brier 留空，而不是写成 NaN
    expect(row.brier === null || row.brier === undefined).toBe(true);
  });

  it('记录预测：概率分布落库，开奖后回填 Brier 分数', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions, evaluatePendingPredictions, getModelLeaderboard } =
      await import('../../src/lib/predict/version-eval');

    // 33 个号码的 logits，前 6 个最高（模拟「主号集中在这几个」）
    const dlLogits = Array.from({ length: 33 }, (_, i) => (i < 6 ? 10 - i : 0));
    const recorded = await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      dlLogits,
      mainMin: 1,
      specialPicks: [9],
    });
    expect(recorded).toBe(1);

    const [rows] = await pool.query(
      `SELECT version, top_combos, probabilities FROM model_predictions`,
    );
    const row = (rows as Array<Record<string, string>>)[0]!;
    const probs = JSON.parse(row.probabilities!) as number[];
    expect(probs).toHaveLength(33);
    // 概率之和 ≈ 一期开号数（双色球 6 个红球）——
    // 这是「每号开出来的概率」口径，不是「和为 1 的份额」。
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(6, 4);
    // 推荐组合是真实号码（1..33）
    expect(JSON.parse(row.top_combos!)[0]).toEqual([1, 2, 3, 4, 5, 6]);

    // 开奖：命中这 6 个号里的 3 个
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 20, 21, 22], [9], '2026-01-02 00:00:00');
    await pool.query(
      `UPDATE model_predictions SET predicted_at = '2025-12-31 00:00:00'`,
    );
    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(1);

    const [scored] = await pool.query(
      `SELECT hits, brier FROM model_predictions`,
    );
    expect((scored as Array<Record<string, unknown>>)[0]!.hits).toBe(3);
    const brier = Number((scored as Array<Record<string, unknown>>)[0]!.brier);
    expect(Number.isFinite(brier)).toBe(true);
    expect(brier).toBeGreaterThan(0);

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board[0]!.avgBrier).not.toBeNull();
  });

  it('三路（贝叶斯/马尔可夫/深度学习）都记录并回填命中，排行榜含基线标签', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions, evaluatePendingPredictions, getModelLeaderboard } =
      await import('../../src/lib/predict/version-eval');

    // 贝叶斯偏好 1..6，马尔可夫偏好 4..9，深度学习偏好 1..6。
    const bayesProbs = Array.from({ length: 33 }, (_, i) => (i < 6 ? 0.9 : 0.01));
    const markovProbs = Array.from({ length: 33 }, (_, i) => (i >= 3 && i < 9 ? 0.9 : 0.01));
    const dlLogits = Array.from({ length: 33 }, (_, i) => (i < 6 ? 10 - i : 0));

    const recorded = await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      drawPickCount: 6,
      dlLogits,
      bayesProbs,
      markovProbs,
      mainMin: 1,
      specialPicks: [9],
      targetIssue: '2026001',
    });
    // 贝叶斯 + 马尔可夫 + 当前模型 = 3 行
    expect(recorded).toBe(3);

    const [rows] = await pool.query(
      `SELECT version, top_combos FROM model_predictions ORDER BY version`,
    );
    const versions = (rows as Array<Record<string, string>>).map((r) => r.version);
    expect(versions).toEqual(['bayes', 'current', 'markov']);
    const bayesRow = (rows as Array<Record<string, string>>).find((r) => r.version === 'bayes')!;
    expect(JSON.parse(bayesRow.top_combos!)[0]).toEqual([1, 2, 3, 4, 5, 6]);
    const markovRow = (rows as Array<Record<string, string>>).find((r) => r.version === 'markov')!;
    expect(JSON.parse(markovRow.top_combos!)[0]).toEqual([4, 5, 6, 7, 8, 9]);

    // 开奖 [1,2,3,20,21,22]：贝叶斯命中 1,2,3 → 3；马尔可夫命中 4,5,6 里的…实际只有 1,2,3 → 0
    await insertDraw('2026001', '2026-01-01', [1, 2, 3, 20, 21, 22], [9], '2026-01-02 00:00:00');
    await pool.query(`UPDATE model_predictions SET predicted_at = '2025-12-31 00:00:00'`);
    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(3);

    const board = await getModelLeaderboard(pool, 'ssq');
    const bayesBoard = board.find((r) => r.version === 'bayes')!;
    const markovBoard = board.find((r) => r.version === 'markov')!;
    expect(bayesBoard.label).toBe('贝叶斯基线');
    expect(markovBoard.label).toBe('马尔可夫基线');
    expect(bayesBoard.avgHits).toBe(3);
    expect(markovBoard.avgHits).toBe(0);
  });

  it('数字型彩种的组合用真实号码（0 起算），不会整体偏移 1', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions } = await import('../../src/lib/predict/version-eval');
    await pool.query(`INSERT INTO games(code, name, source) VALUES('3d','福彩3D','cwl')`);

    // 索引空间 0..9，索引 0 的分数最高 → 真实号码应该是 0
    const dlLogits = Array.from({ length: 10 }, (_, i) => 10 - i);
    await recordVersionPredictions(pool, {
      gameCode: '3d',
      draws: [],
      maxNum: 10,
      pickCount: 3,
      dlLogits,
      mainMin: 0,
      specialPicks: [],
    });

    const [rows] = await pool.query(
      `SELECT top_combos FROM model_predictions WHERE game_code = '3d'`,
    );
    const combos = JSON.parse((rows as Array<Record<string, string>>)[0]!.top_combos!) as number[][];
    expect(combos[0]).toEqual([0, 1, 2]);
  });

  it('排行榜优先按校准分排序（命中数与校准分冲突时听校准分的）', async () => {
    const pool = getTestPool();
    const { getModelLeaderboard } = await import('../../src/lib/predict/version-eval');

    // v-a 命中多但校准差；v-b 命中少但校准好
    for (const [version, hits, brier] of [['v-a', 5, 0.3], ['v-b', 1, 0.05]] as const) {
      await pool.query(
        `INSERT INTO model_predictions
           (game_code, version, predicted_at, top_combos, hits, brier, scored_at)
         VALUES('ssq', ?, '2026-01-01 00:00:00', ?, ?, ?, NOW())`,
        [version, JSON.stringify([[1, 2, 3, 4, 5, 6]]), hits, brier],
      );
    }

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board.map((r) => r.version)).toEqual(['v-b', 'v-a']);
    expect(board[0]!.avgBrier).toBeCloseTo(0.05, 10);
  });

  it('没有校准分的老记录排在有校准分的版本后面', async () => {
    const pool = getTestPool();
    const { getModelLeaderboard } = await import('../../src/lib/predict/version-eval');

    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos, hits, scored_at)
       VALUES('ssq', 'v-old', '2026-01-01 00:00:00', ?, 6, NOW())`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]])],
    );
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos, hits, brier, scored_at)
       VALUES('ssq', 'v-new', '2026-01-01 00:00:00', ?, 1, 0.2, NOW())`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]])],
    );

    const board = await getModelLeaderboard(pool, 'ssq');
    expect(board.map((r) => r.version)).toEqual(['v-new', 'v-old']);
  });

  it('排序键可切换：命中数 / 样本数', async () => {
    const pool = getTestPool();
    const { getModelLeaderboard } = await import('../../src/lib/predict/version-eval');

    // v-a：命中多但只有 1 个样本；v-b：命中少但有 2 个样本
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, predicted_at, top_combos, hits, brier, scored_at)
       VALUES('ssq', 'v-a', '2026-01-01 00:00:00', ?, 5, 0.30, NOW())`,
      [JSON.stringify([[1, 2, 3, 4, 5, 6]])],
    );
    for (const day of ['2026-01-01', '2026-01-02']) {
      await pool.query(
        `INSERT INTO model_predictions
           (game_code, version, predicted_at, top_combos, hits, brier, scored_at)
         VALUES('ssq', 'v-b', ?, ?, 1, 0.05, NOW())`,
        [day, JSON.stringify([[1, 2, 3, 4, 5, 6]])],
      );
    }

    // 默认（Brier）→ v-b 校准更好，排前面
    expect((await getModelLeaderboard(pool, 'ssq')).map((r) => r.version)).toEqual(['v-b', 'v-a']);
    // 按命中数 → v-a 命中多，排前面
    expect((await getModelLeaderboard(pool, 'ssq', 'hits')).map((r) => r.version)).toEqual(['v-a', 'v-b']);
    // 按样本数 → v-b 样本多，排前面
    expect((await getModelLeaderboard(pool, 'ssq', 'samples')).map((r) => r.version)).toEqual(['v-b', 'v-a']);
  });

  it('记录预测：当前模型直接复用已算好的 logits', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions } = await import('../../src/lib/predict/version-eval');

    // 当前模型不重复推理：记录的行用的是传入的 logits。
    const recorded = await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      dlLogits: new Array(33).fill(0),
      mainMin: 1,
      specialPicks: [9],
    });
    expect(recorded).toBe(1);
  });

  it('当前模型按 trainingMeta.version 记录，不再统一写成 current', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions } = await import('../../src/lib/predict/version-eval');
    const { listUsableModels } = await import('../../src/lib/predict/model-versions');

    // 模拟「当前模型带真实版本号」：重训后不同 current 才不会被聚合成一行。
    vi.mocked(listUsableModels).mockReturnValueOnce([
      {
        version: '20261213-185502-probe-job',
        isCurrent: true,
        modelPath: '/nonexistent/model.json',
        label: '当前模型',
      },
    ]);

    await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      dlLogits: new Array(33).fill(0),
      mainMin: 1,
      specialPicks: [9],
    });

    const [rows] = await pool.query(
      `SELECT version, is_current FROM model_predictions`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      version: '20261213-185502-probe-job',
      is_current: 1,
    });
  });

  it('选了历史版本时，记录直接复用主流程算好的 logits', async () => {
    const pool = getTestPool();
    const { recordVersionPredictions } = await import('../../src/lib/predict/version-eval');
    const { listUsableModels } = await import('../../src/lib/predict/model-versions');

    vi.mocked(listUsableModels).mockReturnValueOnce([
      {
        version: '20261213-185502-probe-job',
        isCurrent: true,
        modelPath: '/nonexistent/model.json',
        label: '当前模型',
      },
      {
        version: '20261201-000000-old',
        isCurrent: false,
        modelPath: '/nonexistent/old-model.json',
        label: '版本 20261201-000000',
      },
    ]);

    // 当前模型把分数压在 1..6；历史模型压在 21..26。
    const currentLogits = Array.from({ length: 33 }, (_, i) => (i < 6 ? 10 - i : 0));
    const oldLogits = Array.from({ length: 33 }, (_, i) => (i >= 20 && i < 26 ? 5 : 0));

    const recorded = await recordVersionPredictions(pool, {
      gameCode: 'ssq',
      draws: [],
      maxNum: 33,
      pickCount: 6,
      dlLogits: currentLogits,
      precomputedLogits: { '20261201-000000-old': oldLogits },
      mainMin: 1,
      specialPicks: [9],
    });
    expect(recorded).toBe(2);

    const [rows] = await pool.query(
      `SELECT version, top_combos FROM model_predictions ORDER BY version ASC`,
    );
    const all = rows as Array<{ version: string; top_combos: string }>;
    const current = all.find((row) => row.version === '20261213-185502-probe-job')!;
    const old = all.find((row) => row.version === '20261201-000000-old')!;
    expect(JSON.parse(current.top_combos)[0]).toEqual([1, 2, 3, 4, 5, 6]);
    // 索引 20..25 → 真实号码 21..26（若重复推理失败退回均匀分布，这里就不会是这组）。
    expect(JSON.parse(old.top_combos)[0]).toEqual([21, 22, 23, 24, 25, 26]);
  });
});

describe('补分锚点：target_issue 优先', () => {
  async function seedCatchUpDraws(): Promise<void> {
    // 141 是预测前采到的；142~144 在 12-16 的一次补采里被刷新 fetched_at，
    // 它们的 fetched_at 都晚于 12-15 的预测，但只有 144 才是这次预测的目标期。
    await insertDraw('2026141', '2026-12-08', [1, 2, 3, 4, 5, 6], [7], '2026-12-14 14:00:00');
    await insertDraw('2026142', '2026-12-10', [1, 2, 3, 4, 5, 6], [7], '2026-12-16 15:30:57');
    await insertDraw('2026143', '2026-12-13', [1, 2, 3, 4, 5, 6], [7], '2026-12-16 15:30:57');
    await insertDraw('2026144', '2026-12-15', [10, 13, 27, 30, 31, 32], [8], '2026-12-16 15:30:57');
  }

  it('补采刷新旧期 fetched_at 后，预测仍按 target_issue 归期', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks, target_issue)
       VALUES('ssq', 'v-target', 0, '2026-12-15 09:30:57', ?, ?, '2026144')`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(1);
    const [rows] = await pool.query(
      `SELECT issue, draw_date, hits, special_hit FROM model_predictions WHERE version='v-target'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026144',
      draw_date: '2026-12-15',
      hits: 2,
      special_hit: 1,
    });
  });

  it('已错配到旧期的记录会按 target_issue 自愈重算', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    // 以前按 fetched_at 找，被错配到了 2026142（命中 0）
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, issue, draw_date,
          top_combos, special_picks, hits, special_hit, scored_at, target_issue)
       VALUES('ssq', 'v-bad', 0, '2026-12-15 09:30:57', '2026142', '2026-12-10',
              ?, ?, 0, 0, NOW(), '2026144')`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(1);
    const [rows] = await pool.query(
      `SELECT issue, draw_date, hits, special_hit FROM model_predictions WHERE version='v-bad'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026144',
      draw_date: '2026-12-15',
      hits: 2,
      special_hit: 1,
    });
  });

  it('目标期还没入库 → 保持待开奖，不拿别的期打分', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks, target_issue)
       VALUES('ssq', 'v-pending', 0, '2026-12-15 09:30:57', ?, ?, '2026145')`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(0);
    const [rows] = await pool.query(
      `SELECT issue, hits, scored_at FROM model_predictions WHERE version='v-pending'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: null,
      hits: null,
      scored_at: null,
    });
  });

  it('预测时刻晚于目标期开奖时刻 → 不评分（不把预测前已开出的期当结果）', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    // 双色球 2026-12-15 21:15 开奖；预测发生在 22:00，该期已经开出
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks, target_issue)
       VALUES('ssq', 'v-after-draw', 0, '2026-12-15 22:00:00', ?, ?, '2026144')`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(0);
    const [rows] = await pool.query(
      `SELECT issue, hits, scored_at FROM model_predictions WHERE version='v-after-draw'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: null,
      hits: null,
      scored_at: null,
    });
  });

  it('自愈重算幂等：第二次评测不再改动记录', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, issue, draw_date,
          top_combos, special_picks, hits, special_hit, scored_at, target_issue)
       VALUES('ssq', 'v-idem', 0, '2026-12-15 09:30:57', '2026142', '2026-12-10',
              ?, ?, 0, 0, NOW(), '2026144')`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(1);
    const [first] = await pool.query(
      `SELECT issue, draw_date, hits, special_hit, scored_at FROM model_predictions WHERE version='v-idem'`,
    );
    const firstRow = (first as Array<Record<string, unknown>>)[0]!;

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(0);
    const [second] = await pool.query(
      `SELECT issue, draw_date, hits, special_hit, scored_at FROM model_predictions WHERE version='v-idem'`,
    );
    expect((second as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026144',
      draw_date: '2026-12-15',
      hits: 2,
      special_hit: 1,
    });
    expect((second as Array<Record<string, unknown>>)[0]!.scored_at).toEqual(firstRow.scored_at);
  });

  it('没有 target_issue 的老记录不会匹配到预测日之前的开奖', async () => {
    const pool = getTestPool();
    const { evaluatePendingPredictions } = await import('../../src/lib/predict/version-eval');
    await seedCatchUpDraws();
    await pool.query(
      `INSERT INTO model_predictions
         (game_code, version, is_current, predicted_at, top_combos, special_picks)
       VALUES('ssq', 'v-legacy', 0, '2026-12-15 09:30:57', ?, ?)`,
      [JSON.stringify([[10, 13, 20, 21, 22, 23]]), JSON.stringify([8])],
    );

    expect(await evaluatePendingPredictions(pool, 'ssq')).toBe(1);
    const [rows] = await pool.query(
      `SELECT issue, hits FROM model_predictions WHERE version='v-legacy'`,
    );
    expect((rows as Array<Record<string, unknown>>)[0]).toMatchObject({
      issue: '2026144',
      hits: 2,
    });
  });
});

describe('保留策略：按评分择优', () => {
  it('评分最好的留下，评分最差的被清理；最近的几个无条件保留', async () => {
    const fs2 = await import('node:fs');
    const path2 = await import('node:path');
    const { selectVersionsToKeep } = await import('../../src/lib/predict/version-eval');
    const { listModelVersions } = await import('../../src/lib/predict/model-paths');
    const { MODELS_HISTORY_DIR } = await import('../../src/lib/predict/model-paths');

    const game = 'zz-score-test';
    const dir = path2.join(MODELS_HISTORY_DIR, game);
    fs2.rmSync(dir, { recursive: true, force: true });

    // 6 个版本：v1 最老 … v6 最新
    const versions = Array.from({ length: 6 }, (_, i) => `2026120${i + 1}-000000-s${i}`);
    for (const v of versions) {
      fs2.mkdirSync(dir, { recursive: true });
      fs2.writeFileSync(path2.join(dir, `${v}-model.json`), '{}', 'utf8');
      fs2.writeFileSync(path2.join(dir, `${v}-weights.bin`), 'x', 'utf8');
    }

    const pool = getTestPool();
    // v1 评分最好（3 中），v2/v3 中等，v4 最差（0 中）
    for (const [version, hits] of [['20261201-000000-s0', 3], ['20261202-000000-s1', 2], ['20261203-000000-s2', 1], ['20261204-000000-s3', 0]] as const) {
      await pool.query(
        `INSERT INTO model_predictions
           (game_code, version, predicted_at, top_combos, hits, scored_at)
         VALUES(?, ?, '2026-01-01 00:00:00', ?, ?, NOW())`,
        [game, version, JSON.stringify([[1, 2, 3, 4, 5, 6]]), hits],
      );
    }

    // 保留 4 个：最近 2 个（v6、v5）+ 评分最好的 2 个（v1、v2）
    const { keep, remove } = await selectVersionsToKeep(pool, game as never, 4, 2);
    expect(keep).toContain('20261206-000000-s5'); // 最近
    expect(keep).toContain('20261205-000000-s4'); // 最近
    expect(keep).toContain('20261201-000000-s0'); // 评分最好
    expect(keep).toContain('20261202-000000-s1'); // 评分次好
    expect(remove).toContain('20261204-000000-s3'); // 评分最差
    expect(remove).toContain('20261203-000000-s2');

    fs2.rmSync(dir, { recursive: true, force: true });
    expect(listModelVersions(game)).toEqual([]);
  });

  it('有校准分时按校准分择优，命中数不再主导', async () => {
    const fs2 = await import('node:fs');
    const path2 = await import('node:path');
    const { selectVersionsToKeep } = await import('../../src/lib/predict/version-eval');
    const { MODELS_HISTORY_DIR } = await import('../../src/lib/predict/model-paths');

    const game = 'zz-brier-test';
    const dir = path2.join(MODELS_HISTORY_DIR, game);
    fs2.rmSync(dir, { recursive: true, force: true });

    const versions = Array.from({ length: 6 }, (_, i) => `2026121${i + 1}-000000-b${i}`);
    for (const v of versions) {
      fs2.mkdirSync(dir, { recursive: true });
      fs2.writeFileSync(path2.join(dir, `${v}-model.json`), '{}', 'utf8');
      fs2.writeFileSync(path2.join(dir, `${v}-weights.bin`), 'x', 'utf8');
    }

    const pool = getTestPool();
    // s0 命中最多但校准最差；s1 命中最少但校准最好；s2 命中多但没有校准分
    const rows: Array<[string, number, number | null]> = [
      ['20261211-000000-b0', 6, 0.40],
      ['20261212-000000-b1', 0, 0.01],
      ['20261213-000000-b2', 5, null],
    ];
    for (const [version, hits, brier] of rows) {
      await pool.query(
        `INSERT INTO model_predictions
           (game_code, version, predicted_at, top_combos, hits, brier, scored_at)
         VALUES(?, ?, '2026-01-01 00:00:00', ?, ?, ?, NOW())`,
        [game, version, JSON.stringify([[1, 2, 3, 4, 5, 6]]), hits, brier],
      );
    }

    // 保留 4 个：最近 2 个（b5、b4）+ 校准最好的 2 个（b1 校准最好，b0 次好）
    // b2 命中多但没有校准分 → 排在有校准分的版本之后；
    // b3 完全没有评测记录 → 排最后。
    const { keep, remove } = await selectVersionsToKeep(pool, game as never, 4, 2);
    expect(keep).toContain('20261216-000000-b5'); // 最近
    expect(keep).toContain('20261215-000000-b4'); // 最近
    expect(keep).toContain('20261212-000000-b1'); // 校准最好
    expect(keep).toContain('20261211-000000-b0'); // 校准次好
    expect(remove).toContain('20261213-000000-b2'); // 命中多但没校准分 → 排后面
    expect(remove).toContain('20261214-000000-b3'); // 完全没有评测数据 → 排最后

    fs2.rmSync(dir, { recursive: true, force: true });
  });
});
