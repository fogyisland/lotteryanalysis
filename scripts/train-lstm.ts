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
import { GAME_META } from '../src/lib/predict/game-meta';
import { getTrustedHistoryFrom } from '../src/lib/lottery/catalog';
import { MODELS_DIR, MODELS_HISTORY_DIR, modelPath, weightsPath } from '../src/lib/predict/model-paths';
import { makeVersion, deleteModelVersion, MAX_MODEL_VERSIONS } from '../src/lib/predict/model-versions';
import { loadTf, saveModelToDir, withTrainingMeta } from '../src/lib/predict/tf';
import { deriveSeed, withSeededRandom } from '../src/lib/train/reproducible';
import { CpuGuard, maxCpuRatioFromEnv } from '../src/lib/train/cpu-guard';
import { checkTrainingBackend, slowBackendAllowed, SLOW_BACKEND_NOTICE } from '../src/lib/train/backend';
import type { Db } from '../src/lib/db/client';
import type { ModelTrainingMeta } from '../src/lib/predict/types';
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
}

/**
 * 没有原生后端时的拒绝提示。
 *
 * 退出码 2 表示「环境不对」而不是「训练失败」—— 后台任务 runner 会把它
 * 记成失败并写进日志，管理员一看就知道是环境问题而不是训练问题。
 */
function refuseSlowBackend(): never {
  console.error(SLOW_BACKEND_NOTICE);
  process.exit(2);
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
  const meta = GAME_META[gameCode];
  if (!meta) throw new Error(`未知彩种：${gameCode}`);

  // 与推理端保持同一套索引空间：真实号码先映射到 1..N；
  // 数字型彩种（3D/排列3/排列5/七星彩）的 0 也必须保留。
  const maxNum = meta.mainMax - meta.mainMin + 1;

  // 优先 tfjs-node 原生后端；平台没有可用 binding 时自动退回纯 JS。
  const { tf, native } = await loadTf();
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
  if (!backend.allowed) refuseSlowBackend();
  const { pool } = await import('../src/lib/db/client');

  // 取最近 5000 期，外层按时间正序：LSTM 的序列方向必须是「旧 → 新」。
  //
  // 目录里标了「可信历史起点」的彩种（大乐透 2014-01-01）要**剔除**更早的期次：
  // 那段上游历史数据已知有系统性号码偏差，拿它训练等于让模型去拟合一段脏数据。
  const trustedFrom = getTrustedHistoryFrom(gameCode);
  let rows: unknown;
  try {
    const [queryRows] = await pool.query(
      `SELECT numbers_main FROM (
         SELECT numbers_main, draw_date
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
  const draws = (rows as Array<{ numbers_main: string }>).map((row) => {
    try {
      const parsed: unknown = JSON.parse(row.numbers_main);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((item) => Number(item))
        .filter((num) => Number.isFinite(num))
        .map((num) => num - meta.mainMin + 1)
        .filter((num) => num >= 1 && num <= maxNum);
    } catch {
      console.warn(`[train-lstm] ${gameCode} 存在无法解析的 numbers_main，已跳过该期`);
      return [];
    }
  });

  if (draws.length < SEQUENCE_LENGTH + 1) {
    throw new Error(
      `Not enough draws for ${gameCode}: ${draws.length} < ${SEQUENCE_LENGTH + 1}`,
    );
  }

  console.log(
    `[train-lstm] ${gameCode}: ${draws.length} 期，序列长度 ${SEQUENCE_LENGTH}，`
    + `maxNum=${maxNum}，epochs=${epochs}，batch=${batchSize}`,
  );

  // 输入是 (SEQUENCE_LENGTH, maxNum+1) 多热向量，标签是下一期。
  //
  // ⚠ 用**扁平的 Float32Array**，不用嵌套的 number[][][]：
  // 5000 期 × 30 步 × 34 个号码 = 510 万个数。嵌套 JS 数组要为每个小数组
  // 付对象头 + 装箱的开销 → 实际占用几百 MB，**小内存的机器会被系统 OOM
  // 直接杀掉**（症状：训练跑了约一分钟就没了，日志里什么都看不到，
  // 任务记录只有「pid dead」）。
  // 扁平数组 + 显式 shape：20 MB，且快得多。
  const windowSize = draws.length - SEQUENCE_LENGTH;
  const featureWidth = maxNum + 1;
  const xData = new Float32Array(windowSize * SEQUENCE_LENGTH * featureWidth);
  const yData = new Float32Array(windowSize * featureWidth);
  for (let i = 0; i < windowSize; i++) {
    const sequence = draws.slice(i, i + SEQUENCE_LENGTH);
    const xBase = i * SEQUENCE_LENGTH * featureWidth;
    for (let s = 0; s < SEQUENCE_LENGTH; s++) {
      const rowBase = xBase + s * featureWidth;
      for (const num of sequence[s]!) {
        if (num >= 1 && num <= maxNum) xData[rowBase + num] = 1;
      }
    }
    const yBase = i * featureWidth;
    for (const num of draws[i + SEQUENCE_LENGTH]!) {
      if (num >= 1 && num <= maxNum) yData[yBase + num] = 1;
    }
  }

  const xTensor = tf.tensor3d(xData, [windowSize, SEQUENCE_LENGTH, featureWidth]);
  const yTensor = tf.tensor2d(yData, [windowSize, featureWidth]);

  // 固定随机源，让训练**可复现**。
  //
  // tfjs 的权重初始化（glorotNormal）最终走 Math.random，fit 的数据打散也是。
  // 不固定的话，同一份数据、同样参数重训两次，模型权重不同、预测自然不同——
  // 「历史模型跑出来的差异到底是数据变了还是随机性」就永远分不清。
  // 种子由彩种 + 参数 + 数据快照派生：数据或参数变了，种子就变。
  const snapshot = await readDataSnapshot(pool, gameCode);
  const seed = deriveSeed(`${gameCode}|${epochs}|${batchSize}|${snapshot}`);

  // 用对象装最终损失：TS 的控制流分析看不到回调里的赋值，裸变量会被收窄成 null。
  const metrics: { finalLoss: number | null } = { finalLoss: null };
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
    // 模型：LSTM(64) → Dense(maxNum+1, sigmoid)。
    const m = tf.sequential();
    m.add(tf.layers.lstm({
      units: 64,
      inputShape: [SEQUENCE_LENGTH, maxNum + 1],
      returnSequences: false,
    }));
    m.add(tf.layers.dense({ units: maxNum + 1, activation: 'sigmoid' }));
    m.compile({
      optimizer: tf.train.adam(1e-3),
      loss: 'binaryCrossentropy',
    });
    return m;
  });

  try {
    await withSeededRandom(seed, () =>
      model.fit(xTensor, yTensor, {
        epochs,
        batchSize,
        callbacks: {
          onEpochEnd: (epoch: number, logs?: { loss?: number }) => {
            const loss = logs?.loss;
            if (typeof loss === 'number' && Number.isFinite(loss)) metrics.finalLoss = loss;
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
              + (sleptMs > 0
                ? `  [CPU 让出 ${sleptMs}ms，上限 ${Math.round(cpuMaxRatio * 100)}%（≤ ${cpuGuard.limit.toFixed(1)} 核 / 共 ${cpuGuard.coreCount} 核）]`
                : ''),
            );
          },
        },
      }),
    );

    if (cancelled) throw new TrainCancelledError();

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

      // 把 weightsManifest 的相对路径改成推理端约定的 <gameCode>-weights.bin，
      // 同时把训练元数据写进 model.json —— 模型自带出处，前端才能说清
      // 「这次预测用的是哪个模型、那模型训得怎么样、用的数据到哪一期」。
      const weightFileName = `${gameCode}-weights.bin`;
      const raw: unknown = JSON.parse(fs.readFileSync(tmpModelJsonPath, 'utf8'));
      const manifest = (raw as { weightsManifest?: Array<{ paths?: string[] }> }).weightsManifest;
      if (Array.isArray(manifest)) {
        for (const group of manifest) {
          if (Array.isArray(group.paths) && group.paths.length > 0) {
            group.paths = [weightFileName];
          }
        }
      }
      const meta: ModelTrainingMeta = {
        gameCode,
        version,
        trainedAt: new Date().toISOString(),
        epochs,
        batchSize,
        finalLoss: metrics.finalLoss,
        dataSnapshot: snapshot,
        trainDraws: draws.length,
      };
      fs.writeFileSync(
        tmpModelJsonPath,
        withTrainingMeta(JSON.stringify(raw), meta),
        'utf8',
      );

      // Windows 下目标文件可能被正在推理的进程短暂占用；先删后改名。
      fs.rmSync(modelPath(gameCode), { force: true });
      fs.rmSync(weightsPath(gameCode), { force: true });
      fs.renameSync(tmpWeightsPath, weightsPath(gameCode));
      fs.renameSync(tmpModelJsonPath, modelPath(gameCode));

      // 存历史版本：每次训练的产物都留一份，历史模型才能对比。
      const historyDir = path.join(MODELS_HISTORY_DIR, gameCode);
      fs.mkdirSync(historyDir, { recursive: true });
      const historyRaw: unknown = JSON.parse(fs.readFileSync(modelPath(gameCode), 'utf8'));
      const historyManifest = (historyRaw as { weightsManifest?: Array<{ paths?: string[] }> })
        .weightsManifest;
      if (Array.isArray(historyManifest)) {
        for (const group of historyManifest) {
          if (Array.isArray(group.paths) && group.paths.length > 0) {
            group.paths = [`${version}-weights.bin`];
          }
        }
      }
      fs.writeFileSync(
        path.join(historyDir, `${version}-model.json`),
        JSON.stringify(historyRaw),
        'utf8',
      );
      fs.copyFileSync(weightsPath(gameCode), path.join(historyDir, `${version}-weights.bin`));

      // 保留策略：最近的几个 + **评分最好**的几个（评分 = 历史平均命中个数）。
      // 刚训出来的版本还没被评测过，所以不能只按评分删。
      try {
        const { selectVersionsToKeep } = await import('../src/lib/predict/version-eval');
        const { remove } = await selectVersionsToKeep(pool, gameCode, MAX_MODEL_VERSIONS);
        for (const old of remove) {
          deleteModelVersion(gameCode, old);
        }
        if (remove.length > 0) {
          console.log(
            `[train-lstm] ${gameCode}: 清理 ${remove.length} 个旧版本`
            + `（保留 ${MAX_MODEL_VERSIONS} 个：最近的 3 个 + 评分最好的）`,
          );
        }
      } catch (error) {
        console.error(`[train-lstm] 清理旧版本失败（不影响本次训练）：${(error as Error).message}`);
      }

      // 记录训练指标：最终损失 + 模型版本 + 数据快照 + 载入的期数。
      // 数据快照是「训练时数据里的最后一期」，用来判断模型是否已经过时；
      // 期数说明模型一共见过多少数据。
      //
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
            options: { epochs, batchSize, trigger: 'manual' },
            ...metricsPayload,
          });
        }
      } catch (error) {
        console.error(`[train-lstm] 写入训练指标失败：${(error as Error).message}`);
      }

      console.log(
        `[train-lstm] ${gameCode}: 模型已保存到 ${modelPath(gameCode)}`
        + `（历史版本 ${version}，final loss=`
        + `${metrics.finalLoss === null ? '—' : metrics.finalLoss.toFixed(4)}，`
        + `训练 ${draws.length} 期，数据快照 ${snapshot}）`,
      );
      return { artifactPath: modelPath(gameCode) };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    xTensor.dispose();
    yTensor.dispose();
    model.dispose();
  }
}

export async function trainAll(options: TrainOneOptions = {}): Promise<{ failed: string[] }> {
  const codes = Object.keys(GAME_META) as GameCode[];
  const failed: string[] = [];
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
          console.error(`[train-lstm] ${gameCode} 训练失败：`, error);
        }
        exitCode = 1;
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
