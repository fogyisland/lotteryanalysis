'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { cancelTrainAction, startTrainAction, startTrainByPlanAction } from './actions';
import type { TrainActionError } from './actions';
import type { TrainJob } from '../../../../src/lib/train/db';
import { MAX_EPOCHS, MIN_EPOCHS } from '../../../../src/lib/train/args';
import { jobDuration } from '../../../../src/lib/jobs/status';
import { trainStatusBadge } from './status';

export interface TrainGameView {
  code: string;
  name: string;
  modelExists: boolean;
  weightsExists: boolean;
  modelSize: number | null;
  updatedAt: string | null;
  runningJobUuid: string | null;
}

/** 训练预设（计划）视图：把轮数/批大小固化成可复用的配置。 */
export interface TrainPlanView {
  code: string;
  name: string;
  epochs: number;
  batchSize: number;
}

const EPOCH_OPTIONS = [10, 30, 50, 100, 200];
/** 超过这个轮数就二次确认（纯 JS 后端下 200 轮已经要几小时）。 */
const LONG_RUN_EPOCHS = 200;
const POLL_MS = 5000;

const ERROR_MESSAGES: Record<TrainActionError, string> = {
  no_session: '登录状态已失效，请重新登录。',
  forbidden: '只有管理员可以启动模型训练。',
  unknown_game: '未知彩种，请求已拒绝。',
  invalid_epochs: '训练轮数不合法。',
  unknown_plan: '训练预设不存在。',
  job_running: '已有训练任务在运行（服务器串行执行，同时只训一个彩种）。',
  spawn_failed: '训练进程启动失败，请查看服务器日志。',
  not_found: '训练任务不存在。',
  not_running: '任务已经结束，无需取消。',
  kill_failed: '取消训练进程失败，请稍后重试。',
  invalid_params: '参数不合法，请检查输入。',
  unknown: '操作失败，请查看服务器日志。',
};

function errorText(error: TrainActionError, existingJobUuid?: string): string {
  const base = ERROR_MESSAGES[error] ?? ERROR_MESSAGES.unknown;
  return existingJobUuid ? `${base}（${existingJobUuid.slice(0, 8)}）` : base;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function TrainPanel({
  games,
  jobs,
  plans,
}: {
  games: TrainGameView[];
  jobs: TrainJob[];
  plans: TrainPlanView[];
}) {
  const router = useRouter();
  const [epochs, setEpochs] = useState(100);
  const [planCode, setPlanCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingGame, setPendingGame] = useState<string | null>(null);
  const [pendingCancel, setPendingCancel] = useState<string | null>(null);

  const hasRunning = games.some((game) => game.runningJobUuid !== null)
    || jobs.some((job) => job.status === 'running' || job.status === 'pending');

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [hasRunning, router]);

  const onStart = async (game: TrainGameView): Promise<void> => {
    if (pendingGame !== null || game.runningJobUuid !== null) return;

    // 高轮数会长时间占用 CPU（虽然有配额兜底），先确认一次。
    const effectiveEpochs = planCode
      ? (plans.find((plan) => plan.code === planCode)?.epochs ?? epochs)
      : epochs;
    if (effectiveEpochs > LONG_RUN_EPOCHS) {
      const confirmed = confirm(
        `训练轮数较高（${effectiveEpochs} 轮）。\n\n`
        + '纯 JS 后端下单轮约 1 分钟量级，训练会持续占用 CPU 数小时'
        + '（已受 CPU 配额限制，但仍会拖慢同机的页面与采集）。\n\n'
        + '确定继续？',
      );
      if (!confirmed) return;
    }

    if (game.modelExists) {
      const confirmed = confirm(
        `重新训练 ${game.name} 会覆盖现有模型文件。\n\n`
        + '训练在后台独立进程执行，期间预测继续使用旧模型，完成后自动生效。是否继续？',
      );
      if (!confirmed) return;
    }

    setError(null);
    setNotice(null);
    setPendingGame(game.code);
    try {
      // 选了训练预设就按预设的轮数/批大小跑；否则用手动填的轮数。
      const result = planCode
        ? await startTrainByPlanAction(planCode, game.code)
        : await startTrainAction(game.code, epochs);
      if (result.ok) {
        setNotice(`${game.name} 训练已启动，完成后下次预测会自动加载新模型。`);
        router.refresh();
      } else {
        setError(errorText(result.error, result.existingJobUuid));
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPendingGame(null);
    }
  };
  const onCancel = async (job: TrainJob): Promise<void> => {
    if (pendingCancel !== null) return;
    if (!confirm(`确认取消 ${job.gameCode} 的训练任务？已产生的临时文件会被清理。`)) return;

    setError(null);
    setNotice(null);
    setPendingCancel(job.jobUuid);
    try {
      const result = await cancelTrainAction(job.jobUuid);
      if (result.ok) {
        setNotice('训练任务已取消。');
        router.refresh();
      } else {
        setError(errorText(result.error));
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPendingCancel(null);
    }
  };

  return (
    <>
      <div className="section-heading">
        <div>
          <h2>模型训练</h2>
          <p>每个彩种独立训练；训练进程在后台运行，本页每 5 秒自动刷新。</p>
        </div>
        <label className="train-epochs">
          <span>训练预设</span>
          <select
            value={planCode}
            onChange={(event) => {
              const code = event.target.value;
              setPlanCode(code);
              const plan = plans.find((p) => p.code === code);
              if (plan) setEpochs(plan.epochs);
            }}
            disabled={pendingGame !== null}
          >
            <option value="">自定义轮数</option>
            {plans.map((plan) => (
              <option key={plan.code} value={plan.code}>
                {plan.name}（{plan.epochs} 轮 / batch {plan.batchSize}）
              </option>
            ))}
          </select>
        </label>
        <label className="train-epochs">
          <span>训练轮数</span>
          {/* 自由输入：后端允许 1–500 任意整数，下拉只给几个常用值是不够的
              （想跑 7 轮看收敛、500 轮极限重训都做不到）。预设下拉仍然保留，
              选中预设会把轮数填进来。 */}
          <input
            type="number"
            min={MIN_EPOCHS}
            max={MAX_EPOCHS}
            value={epochs}
            onChange={(event) => {
              setEpochs(Number(event.target.value));
              setPlanCode('');
            }}
            disabled={pendingGame !== null}
          />
        </label>
        <label className="train-epochs">
          <span>常用轮数</span>
          <select
            value=""
            onChange={(event) => {
              if (!event.target.value) return;
              setEpochs(Number(event.target.value));
              setPlanCode('');
            }}
            disabled={pendingGame !== null}
          >
            <option value="">选择…</option>
            {EPOCH_OPTIONS.map((option) => (
              <option key={option} value={option}>{option} 轮</option>
            ))}
          </select>
        </label>
      </div>

      {error && <p className="collect-error train-message" role="alert">{error}</p>}
      {notice && <p className="train-notice train-message" role="status">{notice}</p>}

      <div className="train-grid">
        {games.map((game) => {
          const trained = game.modelExists && game.weightsExists;
          const isRunning = game.runningJobUuid !== null;
          const isStarting = pendingGame === game.code;
          return (
            <article className="train-card" key={game.code}>
              <div className="train-card-head">
                <div>
                  <h3 className="train-card-name">{game.name}</h3>
                  <span className="train-card-code">{game.code}</span>
                </div>
                <span className={`train-badge ${isRunning ? 'running' : trained ? 'trained' : 'missing'}`}>
                  {isRunning ? '训练中' : trained ? '已训练' : '未训练'}
                </span>
              </div>
              <dl className="train-card-meta">
                <div><dt>模型</dt><dd>{formatBytes(game.modelSize)}</dd></div>
                <div><dt>权重</dt><dd>{game.weightsExists ? '已生成' : '缺失'}</dd></div>
                <div><dt>更新时间</dt><dd>{formatDateTime(game.updatedAt)}</dd></div>
              </dl>
              <div className="train-card-actions">
                <button
                  type="button"
                  className="btn btn-collect"
                  onClick={() => void onStart(game)}
                  disabled={isRunning || pendingGame !== null}
                >
                  {isStarting ? '启动中…' : isRunning ? '训练中…' : trained ? '重新训练' : '开始训练'}
                </button>
                {trained && (
                  <a
                    className="btn btn-collect"
                    href={`/admin/train/export?game=${encodeURIComponent(game.code)}`}
                    download
                  >
                    下载模型
                  </a>
                )}
                {isRunning && game.runningJobUuid && (
                  <a className="btn btn-collect" href={`/admin/train/${encodeURIComponent(game.runningJobUuid)}`}>
                    日志
                  </a>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="section-heading">
        <div>
          <h2>训练记录</h2>
          <p>最近 20 条训练任务，可查看日志或取消运行中的任务。</p>
        </div>
      </div>

      {jobs.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有训练记录</strong>
          <span className="empty-text">点击上方「开始训练」后，任务会出现在这里。</span>
        </div>
      ) : (
        <div className="admin-table-wrap">
          <table className="draws">
            <thead>
              <tr>
                <th>任务</th>
                <th>彩种</th>
                <th>状态</th>
                <th className="num">轮数</th>
                <th className="num">载入期数</th>
                <th>开始时间</th>
                <th className="num">耗时</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => {
                const badge = trainStatusBadge(job.status);
                const isActive = job.status === 'running' || job.status === 'pending';
                return (
                  <tr key={job.jobUuid}>
                    <td><code>{job.jobUuid.slice(0, 8)}</code></td>
                    <td>{job.gameCode}</td>
                    <td>
                      <span className={badge.className}>{badge.label}</span>
                      {job.error && job.status === 'failed' && (
                        <span className="train-row-error" title={job.error}>{job.error}</span>
                      )}
                    </td>
                    <td className="num">{job.options.epochs ?? '—'}</td>
                    <td className="num">
                      {job.trainDraws !== null ? job.trainDraws.toLocaleString('zh-CN') : '—'}
                    </td>
                    <td>{formatDateTime(job.startedAt)}</td>
                    <td className="num">{jobDuration(job.startedAt, job.finishedAt)}</td>
                    <td>
                      <span className="row-actions">
                        <a
                          className="btn btn-collect"
                          href={`/admin/train/${encodeURIComponent(job.jobUuid)}`}
                        >日志</a>
                        {isActive && (
                          <button
                            type="button"
                            className="btn btn-collect"
                            onClick={() => void onCancel(job)}
                            disabled={pendingCancel !== null}
                          >
                            {pendingCancel === job.jobUuid ? '取消中…' : '取消'}
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
