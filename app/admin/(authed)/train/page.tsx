import * as fs from 'node:fs';
import Link from 'next/link';
import { GAMES } from '../../../lib/games';
import { modelPath, weightsPath, zoneModelPath, zoneWeightsPath } from '../../../../src/lib/predict/model-paths';
import {
  countTrainJobsByStatus, listRecentTrainJobs, listRunningTrainJobs, reapDeadTrainJobs,
} from '../../../../src/lib/train/db';
import { listTrainPlans } from '../../../../src/lib/train/plans';
import { listLatestTrainQueue } from '../../../../src/lib/train/queue';
import { pool } from '../../../../src/lib/db/client';
import { getTrainConfig } from '../../../../src/lib/settings';
import {
  TrainPanel,
  type TrainGameView,
  type TrainPlanView,
  type TrainBackendView,
  type TrainQueueView,
} from './TrainPanel';
import { nativeBackendInstalled, loadTf } from '../../../../src/lib/predict/tf';
import { getModelStatus } from '../../../../src/lib/predict/model-status';

export const dynamic = 'force-dynamic';

interface TrainPageProps {
  searchParams: Promise<{ game?: string; sort?: string }>;
}

interface ArtifactInfo {
  exists: boolean;
  size: number | null;
  updatedAt: string | null;
}

function readArtifact(filePath: string): ArtifactInfo {
  try {
    const info = fs.statSync(filePath);
    return { exists: true, size: info.size, updatedAt: info.mtime.toISOString() };
  } catch {
    return { exists: false, size: null, updatedAt: null };
  }
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/**
 * 探一次原生后端，拿到「当前训练会跑在哪个后端上 + 为什么」。
 *
 * 探测本身有代价（加载 tfjs-node 要几百 MB 内存、几百毫秒），但：
 *   · 训练页是管理员手动打开的低频页面；
 *   · tfjs 运行时是**进程内缓存**的（tf.ts 的 runtimePromise），
 *     预测路径本来就会加载它，第二次起几乎零成本。
 */
async function probeBackend(installed: boolean): Promise<TrainBackendView> {
  try {
    const { native, nativeError } = await loadTf();
    return { installed, native, reason: nativeError };
  } catch (error) {
    return {
      installed,
      native: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export default async function TrainPage({ searchParams }: TrainPageProps) {
  // 先修复僵尸任务，避免已崩溃的进程一直显示「训练中」并挡住再次训练。
  await reapDeadTrainJobs();

  // 这一页**只做训练**：训练参数与预设在「训练设置」页、模型导入导出在
  // 「模型迁移」页、预测参数与模型验证在「模型验证」页 —— 四件事各归各位。
  await searchParams;

  const [runningJobs, recentJobs, stats, trainPlans, trainConfig, queueRows] = await Promise.all([
    listRunningTrainJobs(),
    listRecentTrainJobs(20),
    countTrainJobsByStatus(),
    listTrainPlans(pool),
    getTrainConfig(pool),
    listLatestTrainQueue(),
  ]);

  // 最近一批「按顺序训练」的队列（没有就为空）。页面每 5 秒自动刷新 → 进度是实时的。
  const queue: TrainQueueView = {
    runId: queueRows[0]?.runId ?? null,
    items: queueRows.map((item) => ({
      id: item.id,
      gameCode: item.gameCode,
      gameName: GAMES.find((game) => game.code === item.gameCode)?.name ?? item.gameCode,
      zone: item.zone,
      status: item.status,
      jobUuid: item.jobUuid,
      error: item.error,
    })),
  };

  const plans: TrainPlanView[] = trainPlans
    .filter((plan) => plan.enabled)
    .map((plan) => ({
      code: plan.code,
      name: plan.name,
      epochs: plan.epochs,
      batchSize: plan.batchSize,
    }));

  const runningByGame = new Map(runningJobs.map((job) => [job.gameCode, job.jobUuid]));
  // 正在跑的任务已经跑了多久（页面每 5 秒自动刷新 → 这里是实时的）。
  //
  // ⚠ 必须在上面那个 games 映射**之前**声明：映射的回调里用它，
  // 而 const 有暂时性死区 —— 声明在后面的话，运行时会直接抛
  // 「Cannot access 'runningStartedAt' before initialization」（页面 500）。
  // （TypeScript 抓不到这种错：它在回调里用，编译期不报错。）
  const runningStartedAt = new Map(
    runningJobs.map((job) => [job.gameCode, job.startedAt]),
  );

  const games: TrainGameView[] = GAMES.map((game) => {
    const model = readArtifact(modelPath(game.code));
    const weights = readArtifact(weightsPath(game.code));
    const updatedAt = weights.updatedAt ?? model.updatedAt;
    // 模型的训练元信息（轮数 / 损失 / 数据快照 / 训练时间 / 版本）——
    // 没有它，页面上只看得见「有个 3.2 MB 的文件」，不知道它是哪次训练、
    // 用了多少数据、效果如何。src/lib/predict/model-status.ts 读的是
    // 模型文件自带的元数据（推理端也在用同一份，保证页面说的与实际加载的一致）。
    const status = getModelStatus(game.code);
    const hasSpecial = game.hasSpecial;
    const specialModelReady = hasSpecial
      && fs.existsSync(zoneModelPath(game.code, 'special'))
      && fs.existsSync(zoneWeightsPath(game.code, 'special'));
    return {
      code: game.code,
      name: game.name,
      modelExists: model.exists,
      weightsExists: weights.exists,
      modelSize: model.size,
      updatedAt,
      runningJobUuid: runningByGame.get(game.code) ?? null,
      modelReady: status.present,
      meta: status.meta,
      runningSince: runningStartedAt.get(game.code) ?? null,
      hasSpecial,
      specialModelReady,
    };
  });

  const trainedCount = games.filter((game) => game.modelReady).length;
  const latestDone = recentJobs.find((job) => job.status === 'done') ?? null;
  // 原生后端装没装（静态检查，不加载它 —— 加载要几百 MB 内存）。
  const nativeInstalled = nativeBackendInstalled();
  // ⚠ 「装了」≠「能用」：tfjs-node 的原生 binding 要么下不下来（国内服务器
  // 连不上 storage.googleapis.com），要么与 Node 版本 ABI 不匹配 —— 这两种
  // 情况下包在、加载却失败，训练会静默退回纯 JS。
  //
  // 所以这里**真的探一次**（loadTf 内部会跑一个算子做探针），把「当前训练
  // 实际跑在哪个后端上」和失败原因直接显示在页面上，
  // 省得管理员对着「已安装」的提示去猜为什么训练被拒绝。
  const backend: TrainBackendView = await probeBackend(nativeInstalled);

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">模型训练</h1>
          <p className="page-lede">
            为每个彩种训练 LSTM 预测模型。训练在独立后台进程中执行，不会阻塞网页请求；
            完成后下一次「生成号码分析」会自动加载新模型。同一彩种同时只能有一个训练任务。
          </p>
          <p className="page-lede">
            这一页<strong>只做训练</strong>。训练参数与预设在
            <Link href="/admin/train-settings">训练设置</Link>，模型导入导出在
            <Link href="/admin/model-transfer">模型迁移</Link>，
            预测参数与「哪个模型更准」在<Link href="/admin/validate">模型验证</Link>。
          </p>
        </div>
      </header>

      <div className="metric-grid admin-metrics" aria-label="模型概况">
        <div className="metric-card">
          <span className="metric-label">彩种总数</span>
          <strong className="metric-value">{GAMES.length}</strong>
          <span className="metric-note">全部可训练彩种</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">已就绪</span>
          <strong className="metric-value">{trainedCount}</strong>
          <span className="metric-note">模型与权重成对存在</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">训练中</span>
          <strong className="metric-value">{stats.running}</strong>
          <span className="metric-note">运行中或等待启动</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">最近完成</span>
          <strong className="metric-value metric-datetime">{formatDateTime(latestDone?.finishedAt ?? null)}</strong>
          <span className="metric-note">最近一次成功训练</span>
        </div>
      </div>

      <TrainPanel
        games={games}
        jobs={recentJobs}
        plans={plans}
        backend={backend}
        defaultEpochs={trainConfig.defaultEpochs}
        queue={queue}
      />

      <p className="muted" style={{ marginTop: '18px' }}>
        训练参数与训练预设在 <Link href="/admin/train-settings">训练设置</Link>；
        模型导入导出在 <Link href="/admin/model-transfer">模型迁移</Link>；
        预测参数与「哪个模型更准」在 <Link href="/admin/validate">模型验证</Link>。
      </p>
    </section>
  );
}
