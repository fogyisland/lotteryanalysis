import * as fs from 'node:fs';
import { GAMES, type GameCode } from '../../../lib/games';
import { modelPath, weightsPath, zoneModelPath, zoneWeightsPath } from '../../../../src/lib/predict/model-paths';
import {
  countTrainJobsByStatus, listRecentTrainJobs, listRunningTrainJobs, reapDeadTrainJobs,
} from '../../../../src/lib/train/db';
import { listTrainPlans } from '../../../../src/lib/train/plans';
import {
  getModelLeaderboard,
  getIssueComparison,
  isLeaderboardSort,
  PREDICTION_KEEP_ISSUES,
} from '../../../../src/lib/predict/version-eval';
import { pool } from '../../../../src/lib/db/client';
import { TrainPanel, type TrainGameView, type TrainPlanView, type TrainBackendView } from './TrainPanel';
import { TrainPlanEditor, type TrainPlanEditView, type TrainPlanGameOption } from './TrainPlanEditor';
import { ModelImportPanel } from './ModelImportPanel';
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

  const params = await searchParams;
  // 排行可以按彩种和排序键切换；非法参数回退到默认值，不报错。
  // GAMES 里的 code 全部来自彩票目录，校验通过即可当作 LotteryGameCode 用。
  const gameCode = (
    GAMES.some((game) => game.code === params.game) ? params.game : 'ssq'
  ) as GameCode;
  const sort = isLeaderboardSort(params.sort) ? params.sort : 'brier';

  const [runningJobs, recentJobs, stats, trainPlans] = await Promise.all([
    listRunningTrainJobs(),
    listRecentTrainJobs(20),
    countTrainJobsByStatus(),
    listTrainPlans(pool),
  ]);

  // 模型版本排行：哪个版本在真实开奖上表现更好（可切彩种、可切排序键）。
  const leaderboard = await getModelLeaderboard(pool, gameCode, sort);
  const leaderboardGame = GAMES.find((game) => game.code === gameCode) ?? GAMES[0]!;

  // 最近 N 期（PREDICTION_KEEP_ISSUES）的逐期对比：每一期各模型分别猜了什么、命中几个。
  const issueCompare = await getIssueComparison(pool, gameCode);

  const plans: TrainPlanView[] = trainPlans
    .filter((plan) => plan.enabled)
    .map((plan) => ({
      code: plan.code,
      name: plan.name,
      epochs: plan.epochs,
      batchSize: plan.batchSize,
    }));

  // 预设编辑器要能改全部预设（不只是启用的），所以这里用完整列表。
  const editablePlans: TrainPlanEditView[] = trainPlans.map((plan) => ({
    code: plan.code,
    name: plan.name,
    enabled: plan.enabled,
    epochs: plan.epochs,
    batchSize: plan.batchSize,
    games: plan.games,
    fireAt: plan.fireAt,
    fireDays: plan.fireDays,
  }));

  const planGameOptions: TrainPlanGameOption[] = GAMES.map((game) => ({
    code: game.code,
    name: game.name,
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
      />

      <div className="section-heading">
        <div>
          <h2>训练预设</h2>
          <p>
            预设把「轮数 / 批大小 / 覆盖彩种 / 自动执行时间」固化成可复用的配置：
            手动按预设启动与周计划自动触发都用这一份。
          </p>
        </div>
      </div>

      <TrainPlanEditor plans={editablePlans} games={planGameOptions} />

      <div className="section-heading">
        <div>
          <h2>模型版本排行</h2>
          <p>
            每次生成号码分析时，历史版本也会各跑一遍；开奖后按真实号码回填。
            主排序是 <strong>Brier 校准分</strong>（预测概率与实际号码的偏差，越小越准）——
            它是连续量，几十期样本就能看出模型差异；「平均命中」是 0/1 事件的离散统计，
            样本少时基本是噪声排序。两个指标都只说明这批样本上的表现，
            <strong>不代表中奖概率</strong>——每期开奖独立随机。
          </p>
        </div>
      </div>

      <div className="admin-filter-bar">
        <form method="get" className="admin-filter-actions">
          <label className="admin-filter-field">
            <span>彩种</span>
            <select name="game" defaultValue={gameCode}>
              {GAMES.map((game) => (
                <option key={game.code} value={game.code}>{game.name}</option>
              ))}
            </select>
          </label>
          <label className="admin-filter-field">
            <span>排序</span>
            <select name="sort" defaultValue={sort}>
              <option value="brier">校准分 Brier（越小越准）</option>
              <option value="hits">主号平均命中（越大越好）</option>
              <option value="samples">样本数（越多越可信）</option>
            </select>
          </label>
          <button type="submit" className="btn">应用</button>
        </form>
      </div>

      {leaderboard.length === 0 ? (
        <div className="empty">
          {leaderboardGame.name}还没有可比较的记录。生成一次号码分析、且对应期开奖后，
          这里会出现各版本的评测结果。
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail">
            <caption className="sr-only">各模型版本的校准分与命中排行</caption>
            <thead>
              <tr>
                <th>版本</th>
                <th className="num">样本数</th>
                <th className="num">校准分 (Brier)</th>
                <th className="num">主号平均命中</th>
                <th className="num">特别号命中</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr key={row.version}>
                  <td>
                    <span className="issue-cell">{row.label}</span>
                    {row.isCurrent && <span className="latest-pill">当前</span>}
                  </td>
                  <td className="num">{row.samples}</td>
                  <td className="num">{row.avgBrier === null ? '—' : row.avgBrier.toFixed(4)}</td>
                  <td className="num">{row.avgHits === null ? '—' : row.avgHits.toFixed(2)}</td>
                  <td className="num">{row.specialHits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-heading">
        <div>
          <h2>最近 {PREDICTION_KEEP_ISSUES} 期逐期对比</h2>
          <p>
            排行是「按版本聚合」的结论，这里是<strong>逐期摊开</strong>：每一期一行，
            每个模型版本一格 —— 该版本当时给出的 Top1 组合，以及实际命中了几个主号。
            能直观看出「哪一期谁猜对了」，而不只是平均分。
            记录只保留最近 {PREDICTION_KEEP_ISSUES} 期（更早的样本对判断模型差异没有额外信息量）。
          </p>
        </div>
      </div>

      {issueCompare.length === 0 ? (
        <div className="empty">
          {leaderboardGame.name}还没有可逐期对比的记录。生成号码分析、且对应期开奖后，
          这里会出现每一期各模型的预测对照。
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail issue-compare-table">
            <caption className="sr-only">最近 {PREDICTION_KEEP_ISSUES} 期各模型版本的逐期预测对比</caption>
            <thead>
              <tr>
                <th>期号</th>
                <th>实际开奖</th>
                {issueCompare[0]!.cells.map((cell) => (
                  <th key={cell.version}>
                    {cell.label}
                    {cell.isCurrent && <span className="latest-pill">当前</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {issueCompare.map((row) => (
                <tr key={row.issue}>
                  <td>
                    <span className="issue-cell">第 {row.issue} 期</span>
                    <small className="issue-compare-date">{row.drawDate}</small>
                  </td>
                  <td>
                    {row.actualMain.length > 0 ? (
                      <span className="combo-balls">
                        {row.actualMain.map((num, index) => (
                          <span className="ball ball-sm" key={`a-${row.issue}-${index}`}>
                            {String(num).padStart(2, '0')}
                          </span>
                        ))}
                        {row.actualSpecial.length > 0 && (
                          <>
                            <span className="combo-plus" aria-hidden="true">+</span>
                            {row.actualSpecial.map((num, index) => (
                              <span className="ball ball-sm special" key={`as-${row.issue}-${index}`}>
                                {String(num).padStart(2, '0')}
                              </span>
                            ))}
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="muted">待开奖</span>
                    )}
                  </td>
                  {row.cells.map((cell) => (
                    <td key={cell.version}>
                      <span className="issue-compare-cell">
                        <span className="combo-balls">
                          {cell.numbers.map((num, index) => (
                            <span
                              className={`ball ball-sm${
                                cell.hits !== null && row.actualMain.includes(num) ? ' ball-hit' : ''
                              }`}
                              key={`p-${row.issue}-${cell.version}-${index}`}
                            >
                              {String(num).padStart(2, '0')}
                            </span>
                          ))}
                        </span>
                        <small className="issue-compare-hits">
                          {cell.hits === null
                            ? '未打分'
                            : `命中 ${cell.hits}${
                                cell.specialHit === null ? '' : cell.specialHit ? ' · 特别号✓' : ' · 特别号✗'
                              }`}
                        </small>
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-heading">
        <div>
          <h2>模型迁移</h2>
          <p>在本机训练、在服务器导入；或从服务器导出备份。</p>
        </div>
      </div>

      <ModelImportPanel />
    </section>
  );
}
