import * as fs from 'node:fs';
import { GAMES } from '../../../lib/games';
import { modelPath, weightsPath } from '../../../../src/lib/predict/model-paths';
import {
  countTrainJobsByStatus, listRecentTrainJobs, listRunningTrainJobs, reapDeadTrainJobs,
} from '../../../../src/lib/train/db';
import { listTrainPlans } from '../../../../src/lib/train/plans';
import { getModelLeaderboard } from '../../../../src/lib/predict/version-eval';
import { pool } from '../../../../src/lib/db/client';
import { TrainPanel, type TrainGameView, type TrainPlanView } from './TrainPanel';
import { ModelImportPanel } from './ModelImportPanel';

export const dynamic = 'force-dynamic';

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

export default async function TrainPage() {
  // 先修复僵尸任务，避免已崩溃的进程一直显示「训练中」并挡住再次训练。
  await reapDeadTrainJobs();

  const [runningJobs, recentJobs, stats, trainPlans] = await Promise.all([
    listRunningTrainJobs(),
    listRecentTrainJobs(20),
    countTrainJobsByStatus(),
    listTrainPlans(pool),
  ]);

  // 模型版本排行：哪个版本在真实开奖上命中更多。
  const leaderboard = await getModelLeaderboard(pool, 'ssq');

  const plans: TrainPlanView[] = trainPlans
    .filter((plan) => plan.enabled)
    .map((plan) => ({
      code: plan.code,
      name: plan.name,
      epochs: plan.epochs,
      batchSize: plan.batchSize,
    }));

  const runningByGame = new Map(runningJobs.map((job) => [job.gameCode, job.jobUuid]));

  const games: TrainGameView[] = GAMES.map((game) => {
    const model = readArtifact(modelPath(game.code));
    const weights = readArtifact(weightsPath(game.code));
    const updatedAt = weights.updatedAt ?? model.updatedAt;
    return {
      code: game.code,
      name: game.name,
      modelExists: model.exists,
      weightsExists: weights.exists,
      modelSize: model.size,
      updatedAt,
      runningJobUuid: runningByGame.get(game.code) ?? null,
    };
  });

  const trainedCount = games.filter((game) => game.modelExists && game.weightsExists).length;
  const latestDone = recentJobs.find((job) => job.status === 'done') ?? null;

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h2 className="page-title">模型训练</h2>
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
          <span className="metric-label">已训练</span>
          <strong className="metric-value">{trainedCount}</strong>
          <span className="metric-note">模型与权重均存在</span>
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

      <div className="admin-action-panel train-hint">
        <div>
          <h3>训练产物</h3>
          <p>
            模型写入 <code>data/models/&lt;彩种&gt;-model.json</code> 与
            <code>data/models/&lt;彩种&gt;-weights.bin</code>。命令行训练同样可用：
            <code>npm run train:lstm -- ssq</code>。
          </p>
        </div>
      </div>

      <TrainPanel games={games} jobs={recentJobs} plans={plans} />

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

      {leaderboard.length === 0 ? (
        <div className="empty">
          还没有可比较的记录。生成一次号码分析、且对应期开奖后，这里会出现各版本的评测结果。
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
          <h2>模型迁移</h2>
          <p>在本机训练、在服务器导入；或从服务器导出备份。</p>
        </div>
      </div>

      <ModelImportPanel />
    </section>
  );
}
