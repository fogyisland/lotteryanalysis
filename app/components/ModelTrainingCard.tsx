import type { ModelTrainingMeta } from '@/src/lib/predict/types';
import type { TrainJob } from '@/src/lib/train/db';

/**
 * 「模型与训练记录」卡片。
 *
 * 回答两个问题：
 *   1. **当前生效的模型是什么** —— 版本、训练时间、轮数、最终 loss、
 *      训练用到的数据到哪一期（数据快照）。
 *   2. **这个彩种训过几次** —— 训练记录表（时间 / 版本 / 轮数 / loss /
 *      数据快照 / 状态）。
 *
 * 两处数据来源不同，说清楚区别：
 *   · 「当前模型」来自**模型文件自带**的 trainingMeta —— 它就是当前生效的
 *     那一份，模型迁移（导入 ZIP）也会把它一起带走；
 *   · 「训练记录」来自 model_train_jobs 表 —— 它记的是训练**任务**，
 *     模型被迁移导入时不会产生新任务，两者可能对不上，属正常。
 */
export interface ModelTrainingCardProps {
  gameCode: string;
  gameName: string;
  /** 当前生效模型的训练元数据；null = 没有模型文件（或老模型没有元数据）。 */
  current: ModelTrainingMeta | null;
  /** 该彩种最近的训练任务。 */
  jobs: TrainJob[];
}

const STATUS_LABELS: Record<string, string> = {
  pending: '排队中',
  running: '训练中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

function formatTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 训练用到的数据快照 "2026142@2026-12-10" → "2026142 期（2026-12-10）"。 */
function formatSnapshot(snapshot: string | null): string {
  if (!snapshot) return '—';
  const [issue, date] = snapshot.split('@');
  return date ? `${issue ?? ''} 期（${date}）` : (issue ?? '—');
}

export default function ModelTrainingCard({ gameCode, gameName, current, jobs }: ModelTrainingCardProps) {
  return (
    <section className="chart-frame" aria-labelledby="model-training-heading">
      <div className="chart-head">
        <div>
          <h3 className="chart-title" id="model-training-heading">模型与训练记录</h3>
          <p className="chart-sub">
            {gameName}（{gameCode.toUpperCase()}）当前生效的深度学习模型，以及该彩种的训练历史。
            模型输出是统计评分，不是中奖概率。
          </p>
        </div>
        <span className="chart-legend-item">训练 {jobs.length} 次</span>
      </div>

      {current ? (
        <div className="summary-row" aria-label="当前模型信息">
          <div className="summary-chip">
            <span className="chip-label">模型版本</span>
            <span className="chip-value">{current.version}</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">训练于</span>
            <span className="chip-value">{formatTime(current.trainedAt)}</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">训练轮数</span>
            <span className="chip-value">{current.epochs} 轮 · 批 {current.batchSize}</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">最终损失</span>
            <span className="chip-value" title="训练集上的二元交叉熵：越小说明模型拟合得越紧，不代表预测准确度">
              {current.finalLoss !== null ? current.finalLoss.toFixed(4) : '—'}
            </span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">训练数据到</span>
            <span className="chip-value">{formatSnapshot(current.dataSnapshot)}</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">载入期数</span>
            <span className="chip-value">
              {current.trainDraws !== null ? `${current.trainDraws.toLocaleString('zh-CN')} 期` : '—'}
            </span>
          </div>
        </div>
      ) : (
        <p className="admin-hint-note">
          <span aria-hidden="true">ⓘ</span>
          当前没有生效的深度学习模型 —— 深度学习分支按<strong>均匀分布</strong>参与融合，
          贝叶斯与马尔可夫分支照常工作。管理员可在后台「模型训练」里训练该彩种
          （训练在服务器上执行）。
        </p>
      )}

      {jobs.length > 0 && (
        <div className="table-wrap">
          <table className="draws table-cards">
            <caption className="sr-only">{gameName}的训练记录</caption>
            <thead>
              <tr>
                <th>开始时间</th>
                <th>状态</th>
                <th className="num">轮数</th>
                <th className="num">载入期数</th>
                <th className="num">最终损失</th>
                <th>数据快照</th>
                <th>模型版本</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.jobUuid}>
                  <td>{formatTime(job.startedAt)}</td>
                  <td data-label="状态">
                    <span className={`admin-badge ${job.status === 'done' ? 'live' : job.status === 'failed' ? 'error' : ''}`}>
                      {STATUS_LABELS[job.status] ?? job.status}
                    </span>
                  </td>
                  <td className="num" data-label="轮数">{job.options.epochs ?? '—'}</td>
                  <td className="num" data-label="载入期数">
                    {job.trainDraws !== null ? job.trainDraws.toLocaleString('zh-CN') : '—'}
                  </td>
                  <td className="num" data-label="最终损失">
                    {job.finalLoss !== null ? job.finalLoss.toFixed(4) : '—'}
                  </td>
                  <td data-label="数据快照">{formatSnapshot(job.dataSnapshot)}</td>
                  <td data-label="模型版本">{job.artifactVersion ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="muted" style={{ marginTop: '0.5rem' }}>
        「当前模型」来自模型文件自带元数据（它就是正在生效的那一份）；
        「训练记录」来自训练任务表 —— 通过模型迁移导入的模型不会产生新任务，
        两者对不上属正常。
      </p>
      <p className="muted" style={{ marginTop: '0.25rem' }}>
        <strong>「最终损失」是训练集上的二元交叉熵</strong> —— 越小说明模型把训练数据
        拟合得越紧，但<strong>不代表预测准确</strong>，更不代表中奖概率。模型的准确度要看
        <strong> Brier 校准分</strong>（后台「模型训练」页的排行榜按它排序）。
      </p>
    </section>
  );
}
