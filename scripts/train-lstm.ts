// Offline training script for LSTM models per game.
// Run: npm run train:lstm -- <gameCode>     (one game)
//      npm run train:lstm -- --all          (all 8 games in parallel)
//      npm run train:lstm -- --epochs 50    (override epochs)
//
// Output: data/models/<gameCode>-model.json (committed)
//         data/models/<gameCode>-weights.bin (gitignored)

import { pool } from '../src/lib/db/client';
import { GAME_META } from '../src/lib/predict/game-meta';
import type { GameCode } from '../app/lib/games';
import * as fs from 'node:fs';
import * as path from 'node:path';

const MODELS_DIR = path.join(process.cwd(), 'data', 'models');
const SEQUENCE_LENGTH = 20;
const DEFAULT_EPOCHS = 100;
const DEFAULT_BATCH_SIZE = 32;

export function modelPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-model.json`);
}

export function weightsPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-weights.bin`);
}

export async function trainOne(
  gameCode: GameCode,
  options: { epochs?: number; batchSize?: number } = {}
): Promise<{ artifactPath: string }> {
  const epochs = options.epochs ?? DEFAULT_EPOCHS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const meta = GAME_META[gameCode];
  // 与推理端保持同一套索引空间：真实号码先映射到 1..N，
  // 数字型彩种（3D/排列3/排列5/七星彩）的 0 也必须保留。
  const maxNum = meta.mainMax - meta.mainMin + 1;

  // Import tfjs-node FIRST to select native backend
  await import('@tensorflow/tfjs-node');
  const tf = await import('@tensorflow/tfjs');

  // Load draws from MySQL：先倒序取最近 5000 期，再按时间正序喂给 LSTM，
  // 否则序列方向是反的（最新一期会被当成序列起点）。
  const [rows] = await pool.query(
    `SELECT numbers_main FROM (
       SELECT numbers_main, draw_date
       FROM draws
       WHERE game_code = ?
       ORDER BY draw_date DESC
       LIMIT 5000
     ) recent
     ORDER BY draw_date ASC`,
    [gameCode]
  );
  const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
    (JSON.parse(r.numbers_main) as unknown[])
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .map((n) => n - meta.mainMin + 1)
      .filter((n) => n >= 1 && n <= maxNum)
  );

  if (draws.length < SEQUENCE_LENGTH + 1) {
    throw new Error(`Not enough draws for ${gameCode}: ${draws.length} < ${SEQUENCE_LENGTH + 1}`);
  }

  // Build sequences: each input is (SEQUENCE_LENGTH, maxNum+1) multi-hot; label is the next draw
  const xs: number[][][] = [];
  const ys: number[][] = [];
  for (let i = 0; i < draws.length - SEQUENCE_LENGTH; i++) {
    const seq = draws.slice(i, i + SEQUENCE_LENGTH);
    const matrix: number[][] = seq.map((draw) => {
      const row = new Array(maxNum + 1).fill(0);
      for (const num of draw) if (num >= 1 && num <= maxNum) row[num] = 1;
      return row;
    });
    // 循环上界保证 i + SEQUENCE_LENGTH 一定在数组内。
    const next = draws[i + SEQUENCE_LENGTH]!;
    const label = new Array(maxNum + 1).fill(0);
    for (const num of next) if (num >= 1 && num <= maxNum) label[num] = 1;
    xs.push(matrix);
    ys.push(label);
  }

  const xTensor = tf.tensor3d(xs);
  const yTensor = tf.tensor2d(ys);

  // Model: LSTM(64) on input (SEQUENCE_LENGTH, maxNum+1) → Dense(maxNum+1, sigmoid)
  const model = tf.sequential();
  model.add(tf.layers.lstm({
    units: 64,
    inputShape: [SEQUENCE_LENGTH, maxNum + 1],
    returnSequences: false,
  }));
  model.add(tf.layers.dense({ units: maxNum + 1, activation: 'sigmoid' }));
  model.compile({
    optimizer: tf.train.adam(1e-3),
    loss: 'binaryCrossentropy',
  });

  await model.fit(xTensor, yTensor, { epochs, batchSize });

  // Save model
  if (!fs.existsSync(MODELS_DIR)) fs.mkdirSync(MODELS_DIR, { recursive: true });
  const targetPath = `file://${MODELS_DIR}/${gameCode}`;
  await model.save(targetPath);

  // Cleanup
  xTensor.dispose();
  yTensor.dispose();
  model.dispose();

  const finalPath = modelPath(gameCode);
  console.log(`[train-lstm] ${gameCode}: saved model to ${finalPath}`);
  return { artifactPath: finalPath };
}

export async function trainAll(options: { epochs?: number; batchSize?: number } = {}): Promise<void> {
  const codes = Object.keys(GAME_META) as GameCode[];
  await Promise.all(codes.map((c) => trainOne(c, options).catch((e) => {
    console.error(`[train-lstm] ${c} failed:`, e);
  })));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--all')) {
    await trainAll();
  } else {
    const gameCode = args[0] as GameCode;
    if (!gameCode || !GAME_META[gameCode]) {
      console.error('Usage: npm run train:lstm -- <gameCode>  OR  --all');
      process.exit(1);
    }
    await trainOne(gameCode);
  }
  await pool.end();
}

if (process.argv[1]?.endsWith('train-lstm.ts')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
