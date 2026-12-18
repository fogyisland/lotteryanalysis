// LSTM 模型训练脚本。
//
// 手动训练：
//   npm run train:lstm -- ssq
//   npm run train:lstm -- --all
//   npm run train:lstm -- ssq --epochs=50 --log-file=data/raw/train/manual.log
//
// 后台触发（由 /admin/train 的「开始训练」按钮启动）：
//   npx tsx scripts/train-lstm.ts --game=ssq --job-id=<uuid>
//   日志由 runner 通过文件描述符重定向，训练进度写回 model_train_jobs。
//
// 产物：
//   data/models/<gameCode>-model.json   （拓扑 + weightsManifest）
//   data/models/<gameCode>-weights.bin  （权重，gitignored）
//
// 关键点：tfjs 保存模型时默认把权重命名为 weights.bin，而推理端读取的是
// <gameCode>-weights.bin。保存完成后必须改写 model.json 里的 weightsManifest，
// 否则 tfjs 会按相对路径去找 weights.bin 而加载失败。

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createWriteStream, type WriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setPriority } from 'node:os';
import { loadEnvFiles, PLATFORM_ENV_FILE } from '../src/lib/mcp/load-env';
import { GAME_META, resolveBetPickCount } from '../src/lib/predict/game-meta';
import { getTrustedHistoryFrom } from '../src/lib/lottery/catalog';
import {
  MODELS_DIR,
  MODELS_HISTORY_DIR,
  modelPath,
  weightsPath,
  zoneModelPath,
  zoneWeightsPath,
  historyModelPath,
  historyWeightsPath,
  type ModelZone,
} from '../src/lib/predict/model-paths';
import { makeVersion, deleteModelVersion, MAX_MODEL_VERSIONS } from '../src/lib/predict/model-versions';
import {
  loadTf,
  saveModelToDir,
  withTrainingMeta,
  loadLayersModelFromFile,
  readTrainingMeta,
} from '../src/lib/predict/tf';
import { normalizeLogits, scoreShape, brierScoreShaped } from '../src/lib/predict/shape';
import { getSpecialZone } from '../src/lib/predict/special';
import { deriveSeed, withSeededRandom } from '../src/lib/train/reproducible';
import { CpuGuard, maxCpuRatioFromEnv } from '../src/lib/train/cpu-guard';
import {
  checkTrainingBackend, slowBackendAllowed, SLOW_BACKEND_NOTICE, SLOW_BACKEND_SUMMARY,
} from '../src/lib/train/backend';
import type { Db } from '../src/lib/db/client';
import type { ModelTrainingMeta } from '../src/lib/predict/types';
import type { LayersModel, SymbolicTensor, Tensor } from '@tensorflow/tfjs';
import {
  DEFAULT_BATCH_SIZE, DEFAULT_EPOCHS, TrainArgsError, parseTrainArgs, type TrainArgs,
} from '../src/lib/train/args';
import type { GameCode } from '../app/lib/games';

// 保持既有导出（test/predict/train-lstm.test.ts 直接引用）。
export { modelPath, weightsPath };

const SEQUENCE_LENGTH = 20;

/** 训练的彩种白名单：GAME_META 的键即受支持彩种。 */
function isKnownGame(code: string): code is GameCode {
  return Object.prototype.hasOwnProperty.call(GAME_META, code);
}

class TrainCancelledError extends Error {
  constructor() {
    super('训练已被取消');
    this.name = 'TrainCancelledError';
  }
}

/**
 * 环境不放行（退出码 2）：属于**配置问题**，不是训练本身失败。
 *
 * 用错误而不是 `process.exit` 把进程掐掉 —— 见 refuseSlowBackend 的说明。
 */
class TrainRefusedError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = 'TrainRefusedError';
  }
}

let cancelled = false;
let logStream: WriteStream | null = null;

/**
 * 把 stdout/stderr 同时镜像到日志文件。
 *
 * ⚠ **后台任务也靠这个 tee 写日志**：runner 不再用 fd 重定向（stdio 是 'ignore'，
 * Windows 上经 shell 启动的子进程也继承不到那个句柄 —— 实测后台训练任务产生
 * 0 字节日志），而是传 `--log-file=<路径>` 让脚本自己写。
 * 所以这里是**唯一的**写入方，不会出现同一行写两遍。
 *
 * 必须在**解析参数之前**就装上（main() 开头）—— 否则参数错时错误信息
 * 只走 stderr，而后台的 stderr 被 'ignore' 丢掉 → 日志 0 字节、
 * 任务行只剩「pid dead」，完全看不出是参数问题。
 */
function teeOutput(logPath: string): void {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  logStream = createWriteStream(logPath, { flags: 'a' });
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream) as (chunk: unknown) => boolean;
    (stream.write as unknown) = (chunk: string | Buffer | Uint8Array): boolean => {
      logStream?.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
      return original(chunk);
    };
  }
}

async function shutdown(): Promise<void> {
  if (logStream) {
    const stream = logStream;
    logStream = null;
    await new Promise<void>((resolve) => stream.end(() => resolve()));
  }
  try {
    const { pool } = await import('../src/lib/db/client');
    await pool.end();
  } catch (error) {
    console.error('[train-lstm] 释放数据库连接失败：', error);
  }
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 把任务终态写回 model_train_jobs；cancelled 优先，不会覆盖已取消状态。 */
async function finishJob(
  jobId: string | null,
  status: 'done' | 'failed' | 'cancelled',
  error: string | null,
  exitCode: number,
): Promise<void> {
  if (!jobId) return;
  try {
    const { finishTrainJob } = await import('../src/lib/train/db');
    const updated = await finishTrainJob(jobId, status, error, exitCode);
    if (!updated) {
      console.log(`[train-lstm] job ${jobId} 已是终态，跳过状态覆盖（${status}）`);
    }
  } catch (dbError) {
    console.error(`[train-lstm] 更新 model_train_jobs 失败：${formatError(dbError)}`);
  }
}

interface TrainOneOptions {
  epochs?: number;
  batchSize?: number;
  jobId?: string;
  /**
   * 允许在没有 tfjs-node 原生 binding 的环境里训练。
   *
   * 默认 false —— 训练应该放在有原生后端的服务器上跑；本机（Windows 装不上
   * 原生 binding）默认直接拒绝，避免误跑几小时的纯 JS 训练。
   */
  allowSlowBackend?: boolean;
  /** 训练日志镜像文件的路径（命令行 --log-file）；记进训练记录用。 */
  logFile?: string | null;
  /**
   * 训练分区。
   *
   *   · 'main'（缺省）—— 主号区。数字型彩种（3D / 排列3 / 排列5 / 七星彩）
   *     按位训练（arch='positional'），其余彩种是袋模型。
   *   · 'special' —— 特别号区（双色球蓝球 / 大乐透后区 / 七乐彩特别号），
   *     与主号区完全独立的一份模型、一套版本历史。
   */
  zone?: ModelZone;
}

/** 一次训练的目标分区：号码范围、取号个数、编码方式与数据列。 */
interface TrainZoneSpec {
  zone: ModelZone;
  min: number;
  max: number;
  /** 每期取号个数（袋模型的 multi-hot 与特别号的 pickCount）。 */
  pick: number;
  /** 按位位数；1 = 袋模型。 */
  positions: number;
  label: string;
  column: 'numbers_main' | 'numbers_special';
}

/**
 * 解析训练目标分区。
 *
 * 特别号区**始终是袋模型**：蓝球 1 个、大乐透后区 2 个，号码之间没有顺序，
 * 按位建模只会把「两个号各自独立」这个假设推得更极端，没有意义。
 */
function resolveTrainZone(gameCode: GameCode, zone: ModelZone): TrainZoneSpec {
  const meta = GAME_META[gameCode];
  if (!meta) throw new Error(`未知彩种：${gameCode}`);

  if (zone === 'special') {
    const special = getSpecialZone(gameCode);
    if (!special) throw new Error(`${gameCode} 没有特别号分区，无法训练特别号模型`);
    return {
      zone,
      min: special.min,
      max: special.max,
      pick: special.pickCount,
      positions: 1,
      label: special.label,
      column: 'numbers_special',
    };
  }

  return {
    zone,
    min: meta.mainMin,
    max: meta.mainMax,
    pick: meta.mainPick,
    positions: meta.positional ? meta.mainPick : 1,
    label: '主号',
    column: 'numbers_main',
  };
}

/** 训练用的滑动窗口数据集（扁平存放，见 trainOne 里的内存说明）。 */
interface WindowDataset {
  xData: Float32Array;
  yData: Float32Array;
  windowSize: number;
  featureWidth: number;
}

function encodeBag(numbers: readonly number[], maxNum: number, target: Float32Array, base: number): void {
  for (const num of numbers) {
    if (num >= 1 && num <= maxNum) target[base + num] = 1;
  }
}

function encodePositional(
  numbers: readonly number[],
  maxNum: number,
  positions: number,
  target: Float32Array,
  base: number,
): void {
  for (let position = 0; position < positions; position++) {
    const num = numbers[position];
    if (num === undefined || num < 1 || num > maxNum) continue;
    target[base + position * maxNum + (num - 1)] = 1;
  }
}

/**
 * 构造滑动窗口特征与标签。
 *
 * 袋模型：宽度 = maxNum+1（0 号位占位，与推理端保持同一编码）；
 * 按位模型：宽度 = 位数 × maxNum（每位一个 one-hot，没有占位位）。
 */
function buildWindows(draws: number[][], maxNum: number, positions: number): WindowDataset {
  const windowSize = draws.length - SEQUENCE_LENGTH;
  if (windowSize <= 0) {
    throw new Error(`历史不足：${draws.length} 期 < 序列长度 ${SEQUENCE_LENGTH + 1}`);
  }
  const featureWidth = positions > 1 ? positions * maxNum : maxNum + 1;
  const xData = new Float32Array(windowSize * SEQUENCE_LENGTH * featureWidth);
  const yData = new Float32Array(windowSize * featureWidth);

  for (let i = 0; i < windowSize; i++) {
    const xBase = i * SEQUENCE_LENGTH * featureWidth;
    for (let s = 0; s < SEQUENCE_LENGTH; s++) {
      const rowBase = xBase + s * featureWidth;
      const numbers = draws[i + s]!;
      if (positions > 1) {
        encodePositional(numbers, maxNum, positions, xData, rowBase);
      } else {
        encodeBag(numbers, maxNum, xData, rowBase);
      }
    }
    const yBase = i * featureWidth;
    const label = draws[i + SEQUENCE_LENGTH]!;
    if (positions > 1) {
      encodePositional(label, maxNum, positions, yData, yBase);
    } else {
      encodeBag(label, maxNum, yData, yBase);
    }
  }

  return { xData, yData, windowSize, featureWidth };
}

/**
 * 留出集上的评估结果。
 *
 * · `brier`：逐号概率与真实号码的均方误差（越小越准，衡量**校准**）。
 * · `expectedHits`：按模型概率选一注，**期望能命中几个号** ——
 *   这就是「快乐8 选 10 个号、命中 20 个里的几个」的量化口径，
 *   随机选的基准是 k × (一期开号数 / 号码池大小)（快乐8 选十 = 2.5）。
 * · `actualHits`：同样这一注在留出集上**实际**命中了几个号（噪声大，
 *   但能看出模型是不是真的比随机好）。
 */
interface HoldoutMetrics {
  brier: number | null;
  expectedHits: number | null;
  actualHits: number | null;
  /** 同口径均匀（随机）基准的 Brier：用来检验「模型是不是比随机还差」。 */
  uniformBrier: number | null;
  /** 逐样本值（非重叠留出窗口，步长 = 序列长度）：配对显著性检验用。 */
  brierSeries: number[];
  expectedSeries: number[];
  uniformSeries: number[];
  samples: number;
}

function emptyHoldoutMetrics(): HoldoutMetrics {
  return {
    brier: null,
    expectedHits: null,
    actualHits: null,
    uniformBrier: null,
    brierSeries: [],
    expectedSeries: [],
    uniformSeries: [],
    samples: 0,
  };
}

/**
 * 配对差值统计量：d_i = candidate_i - baseline_i。
 *
 * 用配对（同一期留出样本上算差）而不是两组均值相减：期与期之间波动巨大，
 * 配对后公共波动被消掉，才能判断「差异是不是超过噪声」。
 * z 的绝对值 > 1.96 约等于双侧 95% 显著。
 */
export interface PairedDiffStats {
  mean: number;
  se: number;
  z: number;
  n: number;
}

export function pairedDiffStats(
  candidate: readonly number[],
  baseline: readonly number[],
): PairedDiffStats | null {
  const n = Math.min(candidate.length, baseline.length);
  if (n < 2) return null;
  const diffs: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = candidate[i];
    const b = baseline[i];
    if (
      typeof a !== 'number' || typeof b !== 'number'
      || !Number.isFinite(a) || !Number.isFinite(b)
    ) {
      return null;
    }
    diffs.push(a - b);
  }
  const mean = diffs.reduce((sum, value) => sum + value, 0) / n;
  const variance = diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const se = Math.sqrt(variance / n);
  const z = se > 0 ? mean / se : mean === 0 ? 0 : Math.sign(mean) * Number.POSITIVE_INFINITY;
  return { mean, se, z, n };
}

/**
 * 用模型在留出集上算 Brier 校准分 + 玩法口径的命中指标。
 *
 * 与线上推理同一套口径：模型输出先按形状归一化（按位模型逐位 softmax，
 * 袋模型保留每号概率）再与真实号码比对，这样「训练时的取舍」和
 * 「用户看到的融合」衡量的是同一件事。
 */
async function modelHoldoutMetrics(
  model: LayersModel,
  xVal: Tensor,
  draws: number[][],
  firstLabelIndex: number,
  maxNum: number,
  positions: number,
  betPick: number,
  drawPickCount: number,
): Promise<HoldoutMetrics> {
  const shape = scoreShape(maxNum, positions);
  const raw = model.predict(xVal);
  const tensor = Array.isArray(raw) ? raw[0] : raw;
  if (!tensor) return emptyHoldoutMetrics();

  try {
    const rows = (await tensor.array()) as number[][];
    if (!Array.isArray(rows) || rows.length === 0) return emptyHoldoutMetrics();
    let brierSum = 0;
    let expectedSum = 0;
    let actualSum = 0;
    let uniformSum = 0;
    let counted = 0;
    const brierSeries: number[] = [];
    const expectedSeries: number[] = [];
    const uniformSeries: number[] = [];

    // ⚠ 相邻窗口共享 SEQUENCE_LENGTH-1 期输入，不是独立样本。
    // 按「序列长度」做步长采样，只用非重叠窗口算均值与显著性 ——
    // 否则有效样本量会被虚报 20 倍，噪声也会被当成「显著提升」。
    for (let i = 0; i < rows.length; i += SEQUENCE_LENGTH) {
      const actual = draws[firstLabelIndex + i];
      if (!actual) break;
      const slice = positions > 1
        ? rows[i]!.slice(0, shape.flatSize)
        : rows[i]!.slice(1, maxNum + 1);
      const probs = normalizeLogits(slice, shape, 1.0);
      const brier = brierScoreShaped(probs, actual, shape);
      // 同口径的均匀（随机）基准：袋模型每号概率 = 开号数 / 号码池大小，
      // 按位模型每位一份均匀分布。
      const uniformProbs = positions > 1
        ? new Array<number>(shape.flatSize).fill(1 / maxNum)
        : new Array<number>(shape.flatSize).fill(drawPickCount / maxNum);
      const uniformBrier = brierScoreShaped(uniformProbs, actual, shape);
      brierSum += brier;
      uniformSum += uniformBrier;
      counted += 1;

      let expected = 0;
      let hits = 0;
      if (positions > 1) {
        // 按位直选：每位取概率最大的那个数字
        for (let position = 0; position < positions; position++) {
          const start = position * shape.poolSize;
          const sliceProbs = probs.slice(start, start + shape.poolSize);
          let bestIndex = 0;
          for (let j = 1; j < sliceProbs.length; j++) {
            if (sliceProbs[j]! > sliceProbs[bestIndex]!) bestIndex = j;
          }
          expected += sliceProbs[bestIndex]!;
          if (actual[position] === bestIndex + 1) hits += 1;
        }
      } else {
        // 袋模型：取概率最高的一注（k 个号）
        const order = probs
          .map((score, index) => ({ score, index }))
          .sort((a, b) => b.score - a.score)
          .slice(0, Math.max(1, betPick));
        const actualSet = new Set(actual);
        for (const item of order) {
          expected += item.score;
          if (actualSet.has(item.index + 1)) hits += 1;
        }
      }
      expectedSum += expected;
      actualSum += hits;
      brierSeries.push(brier);
      expectedSeries.push(expected);
      uniformSeries.push(uniformBrier);
    }
    if (counted === 0) return emptyHoldoutMetrics();
    const brier = brierSum / counted;
    const uniformBrier = uniformSum / counted;
    return {
      // NaN/Inf 说明模型发散（权重损坏）—— 不能当成「评估通过」。
      brier: Number.isFinite(brier) ? brier : null,
      expectedHits: expectedSum / counted,
      actualHits: actualSum / counted,
      uniformBrier: Number.isFinite(uniformBrier) ? uniformBrier : null,
      brierSeries,
      expectedSeries,
      uniformSeries,
      samples: counted,
    };
  } finally {
    tensor.dispose();
  }
}

/**
 * 改写 model.json 的 weightsManifest 指向指定权重文件名，并写入训练元数据。
 *
 * 返回新的 JSON 字符串（不落盘）：同一份拓扑要分别存成「历史版本」与
 * 「当前模型」两份，两者的权重文件名不同（历史用 <version>-weights.bin，
 * 当前用 <彩种>[-special]-weights.bin）。
 */
function writeNamedModel(
  modelJsonPath: string,
  weightFileName: string,
  trainingMeta: ModelTrainingMeta,
): string {
  const raw: unknown = JSON.parse(fs.readFileSync(modelJsonPath, 'utf8'));
  const manifest = (raw as { weightsManifest?: Array<{ paths?: string[] }> }).weightsManifest;
  if (Array.isArray(manifest)) {
    for (const group of manifest) {
      if (Array.isArray(group.paths) && group.paths.length > 0) {
        group.paths = [weightFileName];
      }
    }
  }
  return withTrainingMeta(JSON.stringify(raw), trainingMeta);
}

interface PromoteParams {
  currentModelPath: string;
  candidateArch: 'bag' | 'positional';
  candidateBrier: number | null;
  /** 候选模型在留出集上的期望命中（一注平均能中几个号）。 */
  candidateExpectedHits?: number | null;
  /** 候选模型的完整留出集指标（含逐样本序列，用于配对显著性检验）。 */
  candidateMetrics?: HoldoutMetrics;
  /** 一期开几个号（开奖口径，均匀基准用）；缺省 = positions。 */
  drawPickCount?: number;
  /** 一注几个号（玩法口径；快乐8 按选几来）。缺省 = 目录里的注数。 */
  betPick?: number;
  xValTensor: Tensor;
  draws: number[][];
  firstValLabelIndex: number;
  maxNum: number;
  positions: number;
}

/**
 * 是否把候选模型晋升为 current。
 *
 * 判据是**留出集 Brier**（与线上融合同一套口径），不是训练损失：
 * 训练损失会奖励过拟合，留出集才能真正回答「这个模型在新数据上准不准」。
 * 两道硬门 + 一个显著性门：
 *   1. 候选 Brier 必须有限（训练发散/权重损坏 → 不晋升）；
 *   2. 候选不能显著差于同口径均匀分布（比随机还差的模型宁可不要）；
 *   3. 和当前模型比：只有**配对检验显著更好**（Brier 更低或期望命中更高，
 *      且另一项没有显著变差）才替换；差异在噪声里就保留当前模型。
 * 三种情况可直接晋升：没有当前模型、当前模型编码方式不匹配（旧袋模型不能给
 * 按位流水线用）、当前模型评估失败。
 */
export async function shouldPromote(params: PromoteParams): Promise<boolean> {
  // ⚠ **先看候选模型自己的评估结果**，再看有没有当前模型。
  //
  // 顺序很重要：老逻辑里「没有当前模型 → 无条件晋升」排在最前，于是
  // 「第一次训练 + 候选模型评估失败/发散」会把坏模型挂成 current ——
  // 推理端输出 NaN → 融合全 NaN → 组合生成器吐出「01 02 03 04 05」
  // 这种假预测（现场：大乐透页预测永远是 1 2 3 4 5）。
  //
  // 宁可这个彩种没有模型（深度学习分支按均匀分布兜底、两路融合照常工作），
  // 也不能挂一个坏模型 —— 后者会毁掉**整个**彩种的预测。
  if (params.candidateBrier === null) {
    console.log('[train-lstm] 候选模型留出集评估失败，不晋升（宁可没有模型，也不要坏模型）');
    return false;
  }
  if (!Number.isFinite(params.candidateBrier)) {
    console.warn('[train-lstm] 候选模型留出集 Brier 非有限值（训练发散/权重损坏），不晋升');
    return false;
  }

  const candidateMetrics = params.candidateMetrics ?? null;
  const drawPickCount = params.drawPickCount ?? params.positions;
  const betPick = params.betPick ?? 1;

  // 均匀基准门（双向）：
  //   · 显著差于随机 → 学到的只有噪声（过拟合），不晋升；
  //   · **必须显著优于随机**才有资格晋升。仅仅「不显著更差」说明不了任何东西：
  //     公平开奖下噪声模型很容易通过，而一旦晋升就会以固定先验份额参与融合。
  //   没有可用模型时 DL 分支按均匀分布参与（等价于「没有信息」），这是诚实的默认值。
  if (candidateMetrics && candidateMetrics.uniformSeries.length >= 2) {
    const vsUniform = pairedDiffStats(candidateMetrics.brierSeries, candidateMetrics.uniformSeries);
    if (vsUniform && vsUniform.mean > 0 && vsUniform.z > 1.96) {
      console.warn(
        `[train-lstm] 候选模型留出集 Brier 显著差于均匀基准`
        + `（差 ${vsUniform.mean.toFixed(6)}，z=${vsUniform.z.toFixed(2)}，n=${vsUniform.n}），不晋升`,
      );
      return false;
    }
    if (!vsUniform || !(vsUniform.z < -1.96)) {
      console.log(
        '[train-lstm] 候选模型在留出集上没有显著优于均匀基准'
        + (vsUniform ? `（差 ${vsUniform.mean.toFixed(6)}，z=${vsUniform.z.toFixed(2)}，n=${vsUniform.n}）` : '')
        + '，不晋升',
      );
      return false;
    }
  }

  if (!fs.existsSync(params.currentModelPath)) {
    console.log('[train-lstm] 没有当前模型，候选模型通过均匀基准检验后晋升');
    return true;
  }

  const currentArch = readTrainingMeta(params.currentModelPath)?.arch ?? 'bag';
  if (currentArch !== params.candidateArch) {
    console.log(
      `[train-lstm] 当前模型编码方式（${currentArch}）与新模型（${params.candidateArch}）不一致，晋升候选模型`,
    );
    return true;
  }

  let currentMetrics: HoldoutMetrics | null = null;
  try {
    const currentModel = await loadLayersModelFromFile(params.currentModelPath);
    try {
      currentMetrics = await modelHoldoutMetrics(
        currentModel,
        params.xValTensor,
        params.draws,
        params.firstValLabelIndex,
        params.maxNum,
        params.positions,
        betPick,
        drawPickCount,
      );
    } finally {
      currentModel.dispose();
    }
  } catch (error) {
    console.warn('[train-lstm] 当前模型留出集评估失败，晋升候选模型：', error);
    return true;
  }

  const candidateBrier = params.candidateBrier;
  const currentBrier = currentMetrics?.brier ?? null;
  if (currentBrier === null) {
    console.log('[train-lstm] 当前模型留出集评估无结果，晋升候选模型');
    return true;
  }

  const diff = candidateBrier - currentBrier;
  const candidateExpected = candidateMetrics?.expectedHits ?? params.candidateExpectedHits ?? null;
  const currentExpected = currentMetrics?.expectedHits ?? null;
  console.log(
    `[train-lstm] 留出集 Brier：候选 ${candidateBrier.toFixed(6)}`
    + ` / 当前 ${currentBrier.toFixed(6)}（差 ${diff.toFixed(6)}）`,
  );
  if (candidateExpected !== null && currentExpected !== null) {
    console.log(
      `[train-lstm] 留出集期望命中：候选 ${candidateExpected.toFixed(3)} 个`
      + ` / 当前 ${currentExpected.toFixed(3)} 个`,
    );
  }

  // 显著性门：留出样本按非重叠窗口采样（有效独立样本），配对检验。
  if (candidateMetrics && currentMetrics && currentMetrics.brierSeries.length >= 2) {
    const brierStats = pairedDiffStats(candidateMetrics.brierSeries, currentMetrics.brierSeries);
    const expectedStats = pairedDiffStats(candidateMetrics.expectedSeries, currentMetrics.expectedSeries);
    if (brierStats && expectedStats) {
      console.log(
        `[train-lstm] 配对检验（${brierStats.n} 个非重叠留出样本）：`
        + ` Brier 差 ${brierStats.mean.toFixed(6)}（z=${brierStats.z.toFixed(2)}）`
        + ` / 期望命中差 ${expectedStats.mean.toFixed(3)}（z=${expectedStats.z.toFixed(2)}）`,
      );
      const brierWorse = brierStats.z > 1.96;
      const brierBetter = brierStats.z < -1.96;
      const expectedWorse = expectedStats.z < -1.96;
      const expectedBetter = expectedStats.z > 1.96;
      if (brierWorse || expectedWorse) {
        console.log('[train-lstm] 候选模型在留出集上显著更差，不晋升');
        return false;
      }
      if (brierBetter || expectedBetter) {
        console.log('[train-lstm] 候选模型在留出集上显著更好，晋升');
        return true;
      }
      console.log('[train-lstm] 候选与当前差异不显著（噪声范围内），保留当前模型');
      return false;
    }
  }
  // 没有逐样本序列时（老调用方/极少样本）：退回点估计比较。
  if (!candidateMetrics) return diff <= 0;
  console.log('[train-lstm] 留出样本不足以做显著性检验，保留当前模型');
  return false;
}

/**
 * 没有原生后端时的拒绝提示。
 *
 * 退出码 2 表示「环境不对」而不是「训练失败」—— 后台任务 runner 会把它
 * 记成失败并写进日志，管理员一看就知道是环境问题而不是训练问题。
 *
 * ⚠ **不要改回 `process.exit(2)`**。
 *
 * 日志由进程内的 `createWriteStream` 写（teeOutput），`process.exit` 会在
 * 缓冲区还没落盘时直接结束进程 —— 实测「打出 7 行提示」之后日志文件仍是
 * **0 字节**。于是后台任务行只剩看门狗的「watchdog: 进程已退出」，
 * 管理员完全看不出真正原因是「没启用纯 JS 后端」。
 *
 * 改成抛错误后：main() 走正常收尾 → `finishJob` 把 failed + 原因写回
 * model_train_jobs，`shutdown()` 关闭日志流（缓冲落盘）。
 * 退出码仍为 2（TrainRefusedError.exitCode），语义不变。
 */
function refuseSlowBackend(nativeError: string | null): never {
  console.error(SLOW_BACKEND_NOTICE);
  if (nativeError) {
    // 「装了但用不了」和「压根没装」是两回事，必须分开说 ——
    // 装了的场景（binding 起不来）只有把原始报错带出来才查得动。
    console.error(`[train-lstm] 原生后端不可用的原因：${nativeError}`);
  }
  const detail = nativeError ? `（原生后端：${truncateForRow(nativeError)}）` : '';
  throw new TrainRefusedError(SLOW_BACKEND_SUMMARY + detail);
}

/**
 * 任务行（model_train_jobs.error）里放得下的长度上限。
 *
 * 原生后端的报错有时很长（binding 缺失时会带一串路径与 Node 版本信息），
 * 摘要里截断一下，避免把表格撑爆；完整内容仍然在日志里。
 */
function truncateForRow(text: string, limit = 200): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > limit ? `${oneLine.slice(0, limit)}…` : oneLine;
}

/**
 * 训练时的数据快照：库内最后一期的期号与日期。
 *
 * 它有两个用途：
 *   · 参与随机种子派生 —— 数据变了，种子就变，训练结果本就应该不同；
 *   · 记录到 model_train_jobs —— 事后能判断「这个模型是用哪一期的数据训的」。
 */
async function readDataSnapshot(db: Db, gameCode: string): Promise<string> {
  try {
    const [rows] = await db.query(
      `SELECT issue, draw_date FROM draws WHERE game_code = ? ORDER BY draw_date DESC LIMIT 1`,
      [gameCode],
    );
    const row = (rows as Array<{ issue: string; draw_date: string }>)[0];
    return row ? `${row.issue}@${row.draw_date}` : 'empty';
  } catch (error) {
    console.error(`[train-lstm] 读取数据快照失败：${(error as Error).message}`);
    return 'unknown';
  }
}

export async function trainOne(
  gameCode: GameCode,
  options: TrainOneOptions = {},
): Promise<{ artifactPath: string }> {
  if (cancelled) throw new TrainCancelledError();

  const epochs = options.epochs ?? DEFAULT_EPOCHS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const spec = resolveTrainZone(gameCode, options.zone ?? 'main');
  // 一注几个号（玩法口径）：快乐8 按选几来（默认选十），特别号区就是该区的注数。
  const betPick = spec.zone === 'special'
    ? (getSpecialZone(gameCode)?.pickCount ?? 1)
    : resolveBetPickCount(GAME_META[gameCode]);

  // 与推理端保持同一套索引空间：真实号码先映射到 1..N；
  // 数字型彩种（3D/排列3/排列5/七星彩）的 0 也必须保留。
  const maxNum = spec.max - spec.min + 1;
  const positions = spec.positions;

  // 优先 tfjs-node 原生后端；平台没有可用 binding 时自动退回纯 JS。
  const { tf, native, nativeError } = await loadTf();
  console.log(
    `[train-lstm] TensorFlow 后端：${native ? 'tfjs-node（原生）' : 'tfjs（纯 JS，明显较慢）'}`,
  );
  // 没有原生后端时默认拒绝训练：训练应该在服务器上跑（本机 = 开发机）。
  // 没有原生后端时默认拒绝训练（纯 JS 慢一个数量级以上，且会在开发机上跑）。
  //
  // 放行有两种方式：
  //   · 命令行显式加 --allow-slow-backend（本机冒烟验证用）
  //   · 环境变量 LOTTERY_ALLOW_SLOW_TRAINING=1
  //     ← **服务器用纯 JS 后端部署时用这个**：它是进程级环境变量，
  //       后台按钮 spawn 出来的训练子进程会继承它（spawn 传的是 process.env），
  //       所以「计划训练」与「手动训练」两条路径都放行。
  const backend = checkTrainingBackend(native, slowBackendAllowed(options.allowSlowBackend));
  if (!backend.allowed) refuseSlowBackend(nativeError);
  const { pool } = await import('../src/lib/db/client');

  // 取最近 5000 期，外层按时间正序：LSTM 的序列方向必须是「旧 → 新」。
  //
  // 目录里标了「可信历史起点」的彩种（大乐透 2014-01-01）要**剔除**更早的期次：
  // 那段上游历史数据已知有系统性号码偏差，拿它训练等于让模型去拟合一段脏数据。
  //
  // 训练分区决定读哪一列：主号区读 numbers_main，特别号区读 numbers_special。
  const trustedFrom = getTrustedHistoryFrom(gameCode);
  let rows: unknown;
  try {
    const [queryRows] = await pool.query(
      `SELECT ${spec.column} AS numbers FROM (
         SELECT ${spec.column}, draw_date
         FROM draws
         WHERE game_code = ?${trustedFrom ? ' AND draw_date >= ?' : ''}
         ORDER BY draw_date DESC
         LIMIT 5000
       ) recent
       ORDER BY draw_date ASC`,
      trustedFrom ? [gameCode, trustedFrom] : [gameCode],
    );
    rows = queryRows;
  } catch (error) {
    // 连不上库最常见的原因是「没读到配置文件」：服务器上配置在
    // /var/lib/lottery/lottery.env，SSH 手工跑时环境里通常没有它。
    // MySQL 的报错（user ''@'localhost' / using password: NO）对运维不友好，
    // 这里补一句能直接照做的提示。
    const message = error instanceof Error ? error.message : String(error);
    if (/ER_ACCESS_DENIED_ERROR|using password: NO/.test(message)) {
      console.error(
        '[train-lstm] 连不上数据库：没有读到数据库连接配置。\n'
        + `  服务器上配置文件在 ${PLATFORM_ENV_FILE}（可显式指定）：\n`
        + `    LOTTERY_ENV_FILE=${PLATFORM_ENV_FILE} npm run train:lstm -- ${gameCode}\n`
        + '  本机开发时检查 .env.local 里的 MYSQL_* 配置。',
      );
    }
    throw error;
  }
  const draws = (rows as Array<{ numbers: string | null }>).map((row) => {
    try {
      if (row.numbers === null || row.numbers === undefined) return [];
      const parsed: unknown = JSON.parse(row.numbers);
      if (!Array.isArray(parsed)) return [];
      const indexed = parsed
        .map((item) => Number(item))
        .filter((num) => Number.isFinite(num))
        .map((num) => num - spec.min + 1)
        .filter((num) => num >= 1 && num <= maxNum);
      // 按位模型要求每期位数齐全：缺位的脏数据整期跳过，不然位置会错位。
      // 特别号区是袋模型、但每期固定取 pick 个（大乐透后区 2 个）：缺号同样跳过，
      // 否则 multi-hot 少一位会把「这期只摇了一个后区号」当成事实训练进去。
      if (positions > 1) {
        if (indexed.length !== positions) return [];
      } else if (spec.zone === 'special' && indexed.length !== spec.pick) {
        return [];
      }
      return indexed;
    } catch {
      console.warn(`[train-lstm] ${gameCode} 存在无法解析的 ${spec.column}，已跳过该期`);
      return [];
    }
  });

  if (draws.length < SEQUENCE_LENGTH + 1) {
    throw new Error(
      `Not enough draws for ${gameCode}: ${draws.length} < ${SEQUENCE_LENGTH + 1}`,
    );
  }

  console.log(
    `[train-lstm] ${gameCode}（${spec.label}${spec.zone === 'special' ? '，特别号区' : ''}）: `
    + `${draws.length} 期，序列长度 ${SEQUENCE_LENGTH}，`
    + `maxNum=${maxNum}，位置数=${positions}，epochs=${epochs}，batch=${batchSize}`,
  );

  // 输入是 (SEQUENCE_LENGTH, maxNum+1) 多热向量，标签是下一期。
  //
  // ⚠ 用**扁平的 Float32Array**，不用嵌套的 number[][][]：
  // 5000 期 × 30 步 × 34 个号码 = 510 万个数。嵌套 JS 数组要为每个小数组
  // 付对象头 + 装箱的开销 → 实际占用几百 MB，**小内存的机器会被系统 OOM
  // 直接杀掉**（症状：训练跑了约一分钟就没了，日志里什么都看不到，
  // 任务记录只有「pid dead」）。
  // 扁平数组 + 显式 shape：20 MB，且快得多。
  const dataset = buildWindows(draws, maxNum, positions);

  // 留出集：最后 10% 的窗口（不超过 500 个）不参与训练，只用来算 Brier。
  // 没有留出集就无法比较「新模型是否真的比当前模型更准」—— 只看训练损失
  // 会奖励过拟合，最后推上去的是一个记住历史的模型。
  //
  // 窗口之间重叠 SEQUENCE_LENGTH-1 期，训练区与留出集之间再空出
  // SEQUENCE_LENGTH 个窗口（purge gap）：否则训练最后几期的标签正是
  // 留出集前几期的输入，模型「见过答案」，评估会系统性偏乐观。
  // 三段切分：训练 | purge | 早停集 | purge | 留出集（最终评估与晋升判定）。
  // 早停集只用来决定「在哪个 epoch 停 / 保留哪个 epoch 的权重」；
  // 留出集**从不参与任何选择**，否则晋升判定会带选择泄漏、系统性偏乐观。
  const holdoutWindows = Math.min(
    500,
    Math.max(20, Math.floor(dataset.windowSize * 0.1)),
  );
  const earlyStopWindows = Math.min(
    300,
    Math.max(20, Math.floor(dataset.windowSize * 0.1)),
  );
  const purgeGap = SEQUENCE_LENGTH;
  const trainWindows = dataset.windowSize - holdoutWindows - earlyStopWindows - 2 * purgeGap;
  if (trainWindows < 50) {
    throw new Error(
      `可用训练窗口太少：${trainWindows}（总窗口 ${dataset.windowSize}）—— 历史数据不足`,
    );
  }

  const esStart = trainWindows + purgeGap;
  const valStart = esStart + earlyStopWindows + purgeGap;
  const featureWidth = dataset.featureWidth;
  const trainXData = dataset.xData.subarray(0, trainWindows * SEQUENCE_LENGTH * featureWidth);
  const trainYData = dataset.yData.subarray(0, trainWindows * featureWidth);
  const esXData = dataset.xData.subarray(
    esStart * SEQUENCE_LENGTH * featureWidth,
    (esStart + earlyStopWindows) * SEQUENCE_LENGTH * featureWidth,
  );
  const esYData = dataset.yData.subarray(
    esStart * featureWidth,
    (esStart + earlyStopWindows) * featureWidth,
  );
  const valXData = dataset.xData.subarray(valStart * SEQUENCE_LENGTH * featureWidth);
  const valYData = dataset.yData.subarray(valStart * featureWidth);

  const xTensor = tf.tensor3d(trainXData, [trainWindows, SEQUENCE_LENGTH, featureWidth]);
  const yTensor = tf.tensor2d(trainYData, [trainWindows, featureWidth]);
  const xEsTensor = tf.tensor3d(esXData, [earlyStopWindows, SEQUENCE_LENGTH, featureWidth]);
  const yEsTensor = tf.tensor2d(esYData, [earlyStopWindows, featureWidth]);
  const xValTensor = tf.tensor3d(valXData, [holdoutWindows, SEQUENCE_LENGTH, featureWidth]);
  // 留出集的标签张量不参与训练，只在需要 tf.evaluate 时用；Brier 由真实号码算。
  const yValTensor = tf.tensor2d(valYData, [holdoutWindows, featureWidth]);
  const firstValLabelIndex = valStart + SEQUENCE_LENGTH;

  // 固定随机源，让训练**可复现**。
  //
  // tfjs 的权重初始化（glorotNormal）最终走 Math.random，fit 的数据打散也是。
  // 不固定的话，同一份数据、同样参数重训两次，模型权重不同、预测自然不同——
  // 「历史模型跑出来的差异到底是数据变了还是随机性」就永远分不清。
  // 种子由彩种 + 参数 + 数据快照派生：数据或参数变了，种子就变。
  // 分区与编码方式也进种子：主号区与特别号区是两份独立模型。
  const snapshot = await readDataSnapshot(pool, gameCode);
  const seed = deriveSeed(
    `${gameCode}|${spec.zone}|${positions}|${epochs}|${batchSize}|${snapshot}`,
  );

  // 用对象装最终损失：TS 的控制流分析看不到回调里的赋值，裸变量会被收窄成 null。
  const metrics: { finalLoss: number | null; valLoss: number | null } = {
    finalLoss: null,
    valLoss: null,
  };
  const jobId = options.jobId ?? null;

  // CPU 配额：训练是唯一能吃满 CPU 的进程，占空比压到上限之下（默认 90%），
  // 给同机的 Web 服务和采集留出余量。
  // 优先级：环境变量 > 数据库设置（后台可改）> 默认值。
  const cpuMaxRatio = await resolveMaxCpuRatio(pool);
  const cpuGuard = new CpuGuard({ maxRatio: cpuMaxRatio });

  // 调度优先级：nice +10 —— 有别的进程要跑时让它们先跑（POSIX only）。
  if (process.platform !== 'win32') {
    try {
      setPriority(0, 10);
    } catch (error) {
      console.error('[train-lstm] 调整进程优先级失败（继续训练）：', error);
    }
  }

  const model = await withSeededRandom(seed, () => {
    // 模型：LSTM(64) → Dropout(0.25) → Dense(featureWidth) + L2(1e-4)。
    // · 按位模型（positions > 1）：每位独立 softmax + 逐位交叉熵，保证每位类别分布之和 = 1；
    // · 袋模型（positions = 1）：sigmoid + binaryCrossentropy，输出各号独立开出概率。
    const input = tf.input({ shape: [SEQUENCE_LENGTH, featureWidth] });
    const lstmOut = tf.layers.lstm({
      units: 64,
      returnSequences: false,
      kernelRegularizer: tf.regularizers.l2({ l2: 1e-4 }),
    }).apply(input);
    const dropped = tf.layers.dropout({ rate: 0.25 }).apply(lstmOut);

    if (positions > 1) {
      const logits = tf.layers.dense({
        units: featureWidth,
        activation: 'linear',
        kernelRegularizer: tf.regularizers.l2({ l2: 1e-4 }),
      }).apply(dropped);
      const reshaped = tf.layers.reshape({ targetShape: [positions, maxNum] }).apply(logits);
      const probs = tf.layers.softmax({ axis: -1 }).apply(reshaped);
      const flatOut = tf.layers.reshape({ targetShape: [featureWidth] }).apply(probs);
      const m = tf.model({ inputs: input, outputs: flatOut as SymbolicTensor });
      m.compile({
        optimizer: tf.train.adam(1e-3),
        loss: (yTrue: Tensor, yPred: Tensor) => tf.tidy(() => {
          const yt = yTrue.reshape([-1, positions, maxNum]);
          const yp = yPred.reshape([-1, positions, maxNum]).clipByValue(1e-7, 1 - 1e-7);
          return tf.neg(tf.sum(tf.mul(yt, tf.log(yp)), -1)).mean();
        }),
      });
      return m;
    }

    const bagOut = tf.layers.dense({
      units: featureWidth,
      activation: 'sigmoid',
      kernelRegularizer: tf.regularizers.l2({ l2: 1e-4 }),
    }).apply(dropped);
    const m = tf.model({ inputs: input, outputs: bagOut as SymbolicTensor });
    m.compile({
      optimizer: tf.train.adam(1e-3),
      loss: 'binaryCrossentropy',
    });
    return m;
  });

  // Early Stopping：留出集 val_loss 连续 patience 轮无改善时提前停止，防止在低信噪比数据上过拟合。
  const earlyStopPatience = Math.max(8, Math.floor(epochs * 0.2));
  let bestValLoss = Number.POSITIVE_INFINITY;
  let staleEpochs = 0;
  // 早停集上最优 epoch 的权重快照：训练结束后恢复，而不是保留「最后一个 epoch」。
  const best: { weights: Tensor[] | null } = { weights: null };
  const disposeBestWeights = (): void => {
    best.weights?.forEach((w) => w.dispose());
    best.weights = null;
  };

  try {
    await withSeededRandom(seed, () =>
      model.fit(xTensor, yTensor, {
        epochs,
        batchSize,
        validationData: [xEsTensor, yEsTensor],
        callbacks: {
          onEpochEnd: (epoch: number, logs?: { loss?: number; val_loss?: number }) => {
            const loss = logs?.loss;
            const valLoss = logs?.val_loss;
            if (typeof loss === 'number' && Number.isFinite(loss)) metrics.finalLoss = loss;
            if (typeof valLoss === 'number' && Number.isFinite(valLoss)) {
              metrics.valLoss = valLoss;
              if (valLoss < bestValLoss - 1e-5) {
                bestValLoss = valLoss;
                staleEpochs = 0;
                disposeBestWeights();
                best.weights = model.getWeights().map((w) => w.clone());
              } else {
                staleEpochs += 1;
              }
            }
            const step = epoch + 1;

            // ⚠ **每轮都写一行日志**（不是每 10 轮）。
            //
            // 看门狗判「训练卡死」的依据是「日志多久没更新」（见 src/lib/train/db.ts）。
            // 原来每 10 轮才写一次 → 纯 JS 后端（57 秒/轮）日志间隔 ≈ 9.5 分钟，
            // 而阈值是 30 分钟 —— 余量只有 3 倍。机器比参考机慢 3 倍时，
            // **合法的训练会被看门狗误判成卡死并杀掉**（然后串行闸门放行第二个训练
            // → 两个 LSTM 抢 CPU，正是这段代码要避免的）。
            //
            // 每轮一行日志的开销可以忽略（一行几十字节），换来的余量是 10 倍以上。
            const sleptMs = cpuGuard.pace();

            console.log(
              `[train-lstm] ${gameCode}: epoch ${step}/${epochs}`
              + (typeof loss === 'number' && Number.isFinite(loss) ? ` loss=${loss.toFixed(4)}` : '')
              + (typeof valLoss === 'number' && Number.isFinite(valLoss) ? ` val_loss=${valLoss.toFixed(4)}` : '')
              + (sleptMs > 0
                ? `  [CPU 让出 ${sleptMs}ms，上限 ${Math.round(cpuMaxRatio * 100)}%（≤ ${cpuGuard.limit.toFixed(1)} 核 / 共 ${cpuGuard.coreCount} 核）]`
                : ''),
            );

            if (step >= 10 && staleEpochs >= earlyStopPatience) {
              console.log(
                `[train-lstm] ${gameCode}: val_loss 连续 ${staleEpochs} 轮未改善，触发 Early Stopping`,
              );
              model.stopTraining = true;
            }
          },
        },
      }),
    );

    if (cancelled) throw new TrainCancelledError();

    // 恢复早停集上最优 epoch 的权重（最后一个 epoch 通常已经过拟合）。
    if (best.weights) {
      model.setWeights(best.weights);
      metrics.valLoss = bestValLoss;
      console.log(`[train-lstm] ${gameCode}: 已恢复早停集上最优 epoch 的权重（val_loss=${bestValLoss.toFixed(4)}）`);
    }
    disposeBestWeights();

    fs.mkdirSync(MODELS_DIR, { recursive: true });
    const tmpDir = path.join(MODELS_DIR, `.tmp-${gameCode}-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    try {
      await saveModelToDir(model, tmpDir);

      const tmpModelJsonPath = path.join(tmpDir, 'model.json');
      const tmpWeightsPath = path.join(tmpDir, 'weights.bin');
      if (!fs.existsSync(tmpModelJsonPath) || !fs.existsSync(tmpWeightsPath)) {
        throw new Error(`tfjs 保存产物不完整：${tmpDir}`);
      }

      // 版本号带时间戳前缀（按名字即可排序）+ jobUuid。
      // 提前算：它要写进 model.json 的 trainingMeta，模型才自带出处。
      const version = makeVersion(jobId, new Date());
      const currentModelPath = zoneModelPath(gameCode, spec.zone);
      const currentWeightsPath = zoneWeightsPath(gameCode, spec.zone);

      // 训练元数据跟着模型文件走：哪次训练、什么数据、什么编码方式、留出集损失。
      const trainingMeta: ModelTrainingMeta = {
        gameCode,
        version,
        trainedAt: new Date().toISOString(),
        epochs,
        batchSize,
        finalLoss: metrics.finalLoss,
        valLoss: metrics.valLoss,
        dataSnapshot: snapshot,
        trainDraws: draws.length,
        arch: positions > 1 ? 'positional' : 'bag',
        positions,
        zone: spec.zone,
      };

      // 先落到历史版本（无论是否晋升都要留档）：
      // 权重名用 `<version>-weights.bin`，与 history/ 下的文件名一致。
      const historyPath = historyModelPath(gameCode, version, spec.zone);
      fs.mkdirSync(path.dirname(historyPath), { recursive: true });
      fs.writeFileSync(historyPath, writeNamedModel(tmpModelJsonPath, `${version}-weights.bin`, trainingMeta), 'utf8');
      fs.copyFileSync(tmpWeightsPath, historyWeightsPath(gameCode, version, spec.zone));

      // 候选模型的留出集校准分：与线上推理同一套口径（归一化后逐号 Brier）。
      // 留出集评估：校准分（Brier）+ 玩法口径的期望命中/实际命中。
      const candidateMetrics = await modelHoldoutMetrics(
        model, xValTensor, draws, firstValLabelIndex, maxNum, positions, betPick, spec.pick,
      );
      const candidateBrier = candidateMetrics.brier;
      if (candidateMetrics.expectedHits !== null) {
        console.log(
          `[train-lstm] 留出集（一注 ${betPick} 个号，${candidateMetrics.samples} 个非重叠样本）：期望命中 `
          + `${candidateMetrics.expectedHits.toFixed(3)} 个 / 实际命中 `
          + `${candidateMetrics.actualHits?.toFixed(3) ?? '—'} 个`
          + (candidateMetrics.uniformBrier !== null
            ? ` / Brier ${candidateMetrics.brier?.toFixed(6) ?? '—'}（均匀基准 ${candidateMetrics.uniformBrier.toFixed(6)}）`
            : ''),
        );
      }

      // 晋升判定：留出集上与当前模型配对比较，显著更好才替换 current。
      const promote = await shouldPromote({
        currentModelPath,
        candidateArch: positions > 1 ? 'positional' : 'bag',
        candidateBrier,
        candidateExpectedHits: candidateMetrics.expectedHits,
        candidateMetrics,
        drawPickCount: spec.pick,
        betPick,
        xValTensor,
        draws,
        firstValLabelIndex,
        maxNum,
        positions,
      });

      if (promote) {
        // 当前模型的权重名跟着分区走：主号区 <code>-weights.bin，
        // 特别号区 <code>-special-weights.bin（与 weightsPathForModel 的推导一致）。
        const currentModel = writeNamedModel(
          tmpModelJsonPath,
          path.basename(currentWeightsPath),
          trainingMeta,
        );
        // Windows 下目标文件可能被正在推理的进程短暂占用；先删后写。
        fs.rmSync(currentModelPath, { force: true });
        fs.rmSync(currentWeightsPath, { force: true });
        fs.copyFileSync(tmpWeightsPath, currentWeightsPath);
        fs.writeFileSync(currentModelPath, currentModel, 'utf8');
      }

      // 清理旧版本：主号区按「评分最好」保留，特别号区只按最近保留（无预测记录）。
      try {
        const { selectVersionsToKeep } = await import('../src/lib/predict/version-eval');
        const { remove } = await selectVersionsToKeep(
          pool, gameCode, MAX_MODEL_VERSIONS, 3, spec.zone,
        );
        for (const old of remove) {
          deleteModelVersion(gameCode, old, spec.zone);
        }
        if (remove.length > 0) {
          console.log(`[train-lstm] ${gameCode}（${spec.label}）: 清理 ${remove.length} 个旧版本`);
        }
      } catch (error) {
        console.error(`[train-lstm] 清理旧版本失败（不影响本次训练）：${(error as Error).message}`);
      }

      // 记录训练指标：最终损失 + 模型版本 + 数据快照 + 载入的期数。
      // 后台训练：runner 先建好行，这里只更新指标。
      // 命令行手工训练：没有行，这里补插一条「已完成」的记录 ——
      // 否则「模型与训练记录」里看不到手工训出来的模型。
      const metricsPayload = {
        finalLoss: metrics.finalLoss,
        artifactVersion: version,
        dataSnapshot: snapshot,
        trainDraws: draws.length,
      };
      try {
        if (jobId) {
          const { recordTrainMetrics } = await import('../src/lib/train/db');
          await recordTrainMetrics(jobId, metricsPayload);
        } else {
          const { insertCompletedTrainJob } = await import('../src/lib/train/db');
          await insertCompletedTrainJob({
            jobUuid: randomUUID(),
            gameCode,
            scope: 'single',
            logPath: options.logFile ?? `data/raw/train/${gameCode}.log`,
            options: { epochs, batchSize, trigger: 'manual', zone: spec.zone },
            ...metricsPayload,
          });
        }
      } catch (error) {
        console.error(`[train-lstm] 写入训练指标失败：${(error as Error).message}`);
      }

      const artifactPath = promote ? currentModelPath : historyPath;
      console.log(
        `[train-lstm] ${gameCode}（${spec.label}）: 模型已保存到 ${artifactPath}`
        + `（历史版本 ${version}，final loss=`
        + `${metrics.finalLoss === null ? '—' : metrics.finalLoss.toFixed(4)}，`
        + `val loss=${metrics.valLoss === null ? '—' : metrics.valLoss.toFixed(4)}，`
        + `${promote ? '已晋升为当前模型' : '未晋升，仅留档为历史版本'}）`,
      );
      return { artifactPath };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    xTensor.dispose();
    yTensor.dispose();
    xEsTensor.dispose();
    yEsTensor.dispose();
    xValTensor.dispose();
    yValTensor.dispose();
    disposeBestWeights();
    model.dispose();
  }
}

export async function trainAll(options: TrainOneOptions = {}): Promise<{ failed: string[] }> {
  const zone = options.zone ?? 'main';
  // 特别号区只有部分彩种有（双色球 / 大乐透 / 七乐彩），其余的直接跳过。
  const codes = (Object.keys(GAME_META) as GameCode[])
    .filter((code) => zone === 'main' || getSpecialZone(code) !== null);
  const failed: string[] = [];
  if (codes.length === 0) {
    console.log('[train-lstm] 没有需要训练的特别号区彩种');
    return { failed };
  }
  // 串行训练：8 个 LSTM 同时 fit 会把内存和 CPU 打满，训练页也不支持并发。
  for (const code of codes) {
    if (cancelled) break;
    try {
      await trainOne(code, options);
    } catch (error) {
      if (error instanceof TrainCancelledError) break;
      failed.push(code);
      console.error(`[train-lstm] ${code} 训练失败：`, error);
    }
  }
  return { failed };
}

/**
 * 解析 CPU 占用率上限。
 *
 * 优先级：环境变量 LOTTERY_CPU_MAX_RATIO > 数据库设置（后台「通知与调度」可改）
 * > 默认 0.9（给系统留 10%）。环境变量排最前，方便临时覆盖与排障。
 */
async function resolveMaxCpuRatio(db: Db): Promise<number> {
  const fromEnv = process.env.LOTTERY_CPU_MAX_RATIO;
  if (fromEnv !== undefined && fromEnv.trim() !== '') {
    return maxCpuRatioFromEnv(fromEnv);
  }
  try {
    const { getCpuConfig } = await import('../src/lib/settings');
    const config = await getCpuConfig(db);
    return config.maxRatio;
  } catch (error) {
    console.error('[train-lstm] 读取 CPU 配额设置失败，用默认值：', error);
    return maxCpuRatioFromEnv(undefined);
  }
}

async function main(): Promise<void> {
  // 命令行训练不经过 Next.js，需要显式加载 .env.local（后台任务继承进程 env）。
  loadEnvFiles();

  // ⚠ **先装 tee，再解析参数**。
  //
  // 之前是「解析成功后才装 tee」→ 参数错（多余的参数 / --epochs=abc）时，
  // 错误信息走 stderr，而后台 spawn 的 stdio 是 'ignore' → **错误被丢掉**，
  // 日志文件（runner 建的）保持 0 字节，任务行最后只剩「pid dead」——
  // 完全看不出是参数问题。所以这里先从原始 argv 里把 --log-file 捞出来装上。
  const rawLogFile = process.argv.slice(2)
    .find((a) => a.startsWith('--log-file='))
    ?.slice('--log-file='.length)
    .trim();
  if (rawLogFile) teeOutput(rawLogFile);

  let args: TrainArgs;
  try {
    args = parseTrainArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof TrainArgsError) {
      console.error(`[train-lstm] ${error.message}`);
      console.error('Usage: npm run train:lstm -- <gameCode> | --all [--epochs=N] [--batch-size=N] [--allow-slow-backend]');
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  const options: TrainOneOptions = {
    epochs: args.epochs ?? undefined,
    batchSize: args.batchSize ?? undefined,
    jobId: args.jobId ?? undefined,
    allowSlowBackend: args.allowSlowBackend,
    logFile: args.logFile,
    zone: args.zone,
  };

  let status: 'done' | 'failed' | 'cancelled' = 'done';
  let errorMessage: string | null = null;
  let exitCode = 0;

  if (args.all) {
    try {
      const { failed } = await trainAll(options);
      if (cancelled) {
        status = 'cancelled';
        exitCode = 1;
        errorMessage = null;
      } else if (failed.length > 0) {
        status = 'failed';
        exitCode = 1;
        errorMessage = `failed games: ${failed.join(',')}`;
      }
    } catch (error) {
      status = 'failed';
      exitCode = 1;
      errorMessage = formatError(error);
      console.error('[train-lstm] 批量训练失败：', error);
    }
  } else {
    const gameCode = args.gameCode;
    if (!gameCode || !isKnownGame(gameCode)) {
      status = 'failed';
      exitCode = 1;
      errorMessage = `unknown game: ${gameCode ?? '(missing)'}`;
      console.error(
        `[train-lstm] 未知彩种：${gameCode ?? '(未提供)'}。可选：${Object.keys(GAME_META).join(', ')}`,
      );
    } else {
      try {
        await trainOne(gameCode, options);
      } catch (error) {
        if (error instanceof TrainCancelledError) {
          status = 'cancelled';
        } else {
          status = 'failed';
          errorMessage = formatError(error);
          // 拒绝训练不是崩溃：只打原因，不打栈 —— 栈会把日志尾部占满，
          // 看门狗的摘要就变成一排无意义的 `at async main (…)`。
          if (error instanceof TrainRefusedError) {
            console.error(`[train-lstm] ${gameCode}：${errorMessage}`);
          } else {
            console.error(`[train-lstm] ${gameCode} 训练失败：`, error);
          }
        }
        // 环境不放行（没有原生后端且未开纯 JS）仍然是退出码 2。
        exitCode = error instanceof TrainRefusedError ? error.exitCode : 1;
      }
    }
  }

  process.exitCode = exitCode;
  await finishJob(args.jobId, status, errorMessage, exitCode);
}

if (process.argv[1]?.endsWith('train-lstm.ts')) {
  process.on('SIGTERM', () => {
    cancelled = true;
    console.log('\n[!] 收到 SIGTERM，正在停止训练...');
  });
  process.on('SIGINT', () => {
    cancelled = true;
    console.log('\n[!] 收到 SIGINT，正在停止训练...');
  });

  main()
    .catch(async (error) => {
      console.error(error);
      process.exitCode = 1;
      let jobId: string | null = null;
      try {
        jobId = parseTrainArgs(process.argv.slice(2)).jobId;
      } catch {
        jobId = null;
      }
      await finishJob(jobId, 'failed', formatError(error), 1);
    })
    .finally(async () => {
      await shutdown();
    });
}
