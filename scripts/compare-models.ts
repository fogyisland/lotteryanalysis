// scripts/compare-models.ts
//
// 对比两个模型版本在同一批数据上的推理输出。
//
// 回答的是「历史模型跑出来的会不会有不同」：
//   · 训练已固定随机源（src/lib/train/reproducible.ts）→ 同参数 + 同数据 ⇒ 输出应当**完全一致**
//   · 数据变了（采集了新期号）⇒ 输出自然不同
//
// 用法：
//   npx tsx scripts/compare-models.ts <gameCode> [versionA] [versionB]
//     versionA/versionB 省略时：对比「当前生效的模型」与「最近一个历史版本」。
//     也可以用 'current' 表示当前模型。

import { pool } from '../src/lib/db/client';
import { GAME_META } from '../src/lib/predict/game-meta';
import { DlProvider } from '../src/lib/predict/providers/DlProvider';
import { softmaxWithTemperature } from '../src/lib/predict/normalize';
import {
  historyModelPath,
  listModelVersions,
  modelPath,
} from '../src/lib/predict/model-paths';
import type { GameCode } from '../app/lib/games';

const MAX_HISTORY_DRAWS = 1000;

interface VersionRef {
  label: string;
  modelPath: string;
}

function resolveVersion(gameCode: string, ref: string): VersionRef {
  if (ref === 'current') {
    return { label: '当前模型', modelPath: modelPath(gameCode) };
  }
  return { label: `历史版本 ${ref}`, modelPath: historyModelPath(gameCode, ref) };
}

async function loadDraws(gameCode: string, mainMin: number, mainMax: number): Promise<number[][]> {
  const [rows] = await pool.query(
    `SELECT numbers_main FROM (
       SELECT numbers_main, draw_date
         FROM draws
        WHERE game_code = ?
        ORDER BY draw_date DESC
        LIMIT ?
     ) recent
     ORDER BY draw_date ASC`,
    [gameCode, MAX_HISTORY_DRAWS],
  );
  return (rows as Array<{ numbers_main: string }>).map((row) => {
    const parsed: unknown = JSON.parse(row.numbers_main);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((n) => Number(n))
      .filter((n) => n >= mainMin && n <= mainMax)
      .map((n) => n - mainMin + 1);
  });
}

function topNumbers(probs: number[], min: number, count = 5): string[] {
  return probs
    .map((p, i) => ({ num: min + i, p }))
    .sort((a, b) => b.p - a.p)
    .slice(0, count)
    .map((x) => `${x.num}(${x.p.toFixed(4)})`)
    .join(' ');
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

async function main(): Promise<void> {
  const [gameCodeArg, versionAArg, versionBArg] = process.argv.slice(2);
  if (!gameCodeArg) {
    console.error('用法：npx tsx scripts/compare-models.ts <gameCode> [versionA] [versionB]');
    process.exitCode = 1;
    return;
  }

  const meta = GAME_META[gameCodeArg as GameCode];
  if (!meta) {
    console.error(`未知彩种：${gameCodeArg}`);
    process.exitCode = 1;
    return;
  }
  const gameCode = gameCodeArg as GameCode;

  const versions = listModelVersions(gameCode);
  let refA: string;
  let refB: string;
  if (versionAArg && versionBArg) {
    refA = versionAArg;
    refB = versionBArg;
  } else if (versions.length > 0) {
    refA = 'current';
    refB = versions[0]!;
  } else {
    console.error(`彩种 ${gameCode} 还没有历史版本，先训练一次再对比。`);
    console.error(`当前历史版本列表：${versions.join(', ') || '(空)'}`);
    process.exitCode = 1;
    return;
  }

  const a = resolveVersion(gameCode, refA);
  const b = resolveVersion(gameCode, refB);
  const maxNum = meta.mainMax - meta.mainMin + 1;
  const draws = await loadDraws(gameCode, meta.mainMin, meta.mainMax);

  console.log(`彩种 ${gameCode}（主区 ${meta.mainMin}–${meta.mainMax}，样本 ${draws.length} 期）`);
  console.log(`A = ${a.label}`);
  console.log(`B = ${b.label}\n`);

  const scores: number[][] = [];
  for (const ref of [a, b]) {
    const provider = new DlProvider(gameCode, { modelPath: ref.modelPath });
    try {
      const logits = await provider.score({ gameCode, draws, maxNum, pickCount: meta.mainPick });
      scores.push(softmaxWithTemperature(logits, 1.0));
      console.log(`${ref.label}  模型版本哈希 ${provider.version()}`);
      console.log(`  Top5：${topNumbers(scores[scores.length - 1]!, meta.mainMin)}\n`);
    } finally {
      // 共享模型缓存只断引用、不销毁模型本体（见 DlProvider 文件头）。
      provider.dispose();
    }
  }

  const [pa, pb] = scores as [number[], number[]];
  let maxDiff = 0;
  let sumDiff = 0;
  let identical = true;
  for (let i = 0; i < pa.length; i++) {
    const diff = Math.abs(pa[i]! - pb[i]!);
    if (diff > maxDiff) maxDiff = diff;
    sumDiff += diff;
    if (diff > 1e-12) identical = false;
  }
  const meanDiff = sumDiff / Math.max(1, pa.length);

  console.log('=== 差异 ===');
  console.log(`  逐号最大差异：${maxDiff.toExponential(3)}`);
  console.log(`  逐号平均差异：${meanDiff.toExponential(3)}`);
  console.log(`  余弦相似度  ：${cosineSimilarity(pa, pb).toFixed(10)}`);
  console.log(`  是否完全一致：${identical ? '是' : '否'}`);
  console.log(
    '\n完全一致 ⇒ 同参数 + 同数据 + 固定随机源 ⇒ 模型可复现；'
    + '\n有差异   ⇒ 训练时的数据快照不同（采集了新期号）或参数不同。',
  );

  await pool.end();
}

await main();
