'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { cancelTrainAction, startTrainAction, startTrainByPlanAction } from './actions';
import type { TrainActionError } from './actions';
import type { TrainJob } from '../../../../src/lib/train/db';
import { MAX_EPOCHS, MIN_EPOCHS } from '../../../../src/lib/train/args';
import { jobDuration } from '../../../../src/lib/jobs/status';
import { trainStatusBadge } from './status';
import { FORCE_PURE_JS_ENV } from '../../../../src/lib/predict/backend-env';
import type { ModelTrainingMeta } from '../../../../src/lib/predict/types';
import { SESSION_EXPIRED_LABEL } from '../../error-labels';

export interface TrainGameView {
  code: string;
  name: string;
  modelExists: boolean;
  weightsExists: boolean;
  modelSize: number | null;
  updatedAt: string | null;
  runningJobUuid: string | null;
  /** 模型文件与权重文件是否成对存在（推理端加载的也是这两个 ✓）。 */
  modelReady: boolean;
  /** 模型自带的训练元信息（轮数 / 损失 / 数据快照 / 训练时间 / 版本）。 */
  meta: ModelTrainingMeta | null;
  /** 本次训练的开始时间（训练中显示「已跑 X 分钟」）。 */
  runningSince: string | null;
  /** 该彩种是否有特别号分区（双色球蓝球 / 大乐透后区 / 七乐彩特别号）。 */
  hasSpecial: boolean;
  /** 特别号区的独立模型是否已就绪（模型与权重成对存在）。 */
  specialModelReady: boolean;
}

/** 训练预设（计划）视图：把轮数/批大小固化成可复用的配置。 */
export interface TrainPlanView {
  code: string;
  name: string;
  epochs: number;
  batchSize: number;
}

/**
 * 训练后端的真实状态（页面加载时**探过一次**，不是看包在不在）。
 *
 * 为什么不能只看「装没装」：tfjs-node 的原生 binding 要么下不下来
 * （服务器连不上 storage.googleapis.com），要么与 Node 版本 ABI 不匹配 ——
 * 这两种情况下包在、加载却失败，训练会静默退回纯 JS，
 * 而页面却显示「原生已安装」，管理员完全看不出问题在哪。
 */
export interface TrainBackendView {
  /** 原生后端包在不在（静态检查）。 */
  installed: boolean;
  /** 原生后端当前**真正**可用吗（探针跑过算子）。 */
  native: boolean;
  /** 不可用的原因（null = 可用）。 */
  reason: string | null;
}

const EPOCH_OPTIONS = [10, 30, 50, 100, 200];
/** 超过这个轮数就二次确认（纯 JS 后端下 200 轮已经要几小时）。 */
const LONG_RUN_EPOCHS = 200;
const POLL_MS = 5000;

const ERROR_MESSAGES: Record<TrainActionError, string> = {
  no_session: SESSION_EXPIRED_LABEL,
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
  backend,
  defaultEpochs,
}: {
  games: TrainGameView[];
  jobs: TrainJob[];
  plans: TrainPlanView[];
  /** 训练后端的真实状态（页面加载时探过）。 */
  backend: TrainBackendView;
  /**
   * 默认训练轮数（来自「训练设置」页，存在 settings 里）。
   *
   * 以前这里是写死的 100：刷新一次就回到 100，想用 30 轮每次都得重填。
   */
  defaultEpochs?: number;
}) {
  const router = useRouter();
  const [epochs, setEpochs] = useState(defaultEpochs ?? 100);
  const [planCode, setPlanCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [pendingCancel, setPendingCancel] = useState<string | null>(null);

  const hasRunning = games.some((game) => game.runningJobUuid !== null)
    || jobs.some((job) => job.status === 'running' || job.status === 'pending');

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [hasRunning, router]);

  const onStart = async (game: TrainGameView, zone: 'main' | 'special' = 'main'): Promise<void> => {
    if (pendingKey !== null || game.runningJobUuid !== null) return;
    const key = `${game.code}|${zone}`;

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

    const modelExists = zone === 'special' ? game.specialModelReady : game.modelExists;
    if (modelExists) {
      const target = zone === 'special' ? `${game.name} 的特别号模型` : `${game.name} 的模型`;
      const confirmed = confirm(
        `重新训练${target}会覆盖现有模型文件。\n\n`
        + '训练在后台独立进程执行，期间预测继续使用旧模型，完成后自动生效。是否继续？',
      );
      if (!confirmed) return;
    }

    setError(null);
    setNotice(null);
    setPendingKey(key);
    try {
      // 选了训练预设就按预设的轮数/批大小跑；否则用手动填的轮数。
      const result = planCode
        ? await startTrainByPlanAction(planCode, game.code, zone)
        : await startTrainAction(game.code, epochs, zone);
      if (result.ok) {
        setNotice(
          `${game.name}${zone === 'special' ? '（特别号区）' : ''}训练已启动，完成后下次预测会自动加载新模型。`,
        );
        router.refresh();
      } else {
        setError(errorText(result.error, result.existingJobUuid));
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPendingKey(null);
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
      {/* 训练参数工具条：预设 / 轮数 / 常用轮数 + 预计耗时提示 */}
      <div className="train-toolbar">
        <div className="train-toolbar-head">
          <h2>模型训练</h2>
          <p>每个彩种独立训练；训练进程在后台运行，本页每 5 秒自动刷新。</p>
        </div>
        <div className="train-toolbar-fields">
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
              disabled={pendingKey !== null}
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
              disabled={pendingKey !== null}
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
              disabled={pendingKey !== null}
            >
              <option value="">选择…</option>
              {EPOCH_OPTIONS.map((option) => (
                <option key={option} value={option}>{option} 轮</option>
              ))}
            </select>
          </label>
        </div>
        <p className="train-toolbar-hint">
          {epochs > 0 && (
            <>
              当前 <strong>{epochs} 轮</strong>
              {epochs >= 50 && (
                ' —— 纯 JS 后端下大约要 ' + Math.round(epochs * 0.95) + ' 分钟/彩种'
                + '（装了原生后端约为三分之一）。'
              )}
            </>
          )}
        </p>
        <div className="train-toolbar-notes">
          <p>
            <strong>训练好的模型怎么用</strong>：不需要任何额外配置 ——
            打开该彩种的「号码分析实验」页点「生成号码分析」时，深度学习通道会
            <strong>自动加载</strong>当前这份模型（与贝叶斯、马尔可夫两个通道一起算分融合）。
            卡片上的「去生成号码分析」就是直达链接。
          </p>
          <p>
            <strong>训练后端</strong>：
            {backend.native ? (
              <>
                <span className="train-backend-native">原生（tfjs-node）可用</span>
                —— 训练快约 3 倍。
                想强制只用纯 JS：配置文件里加 <code>{FORCE_PURE_JS_ENV}=1</code> 后重启。
              </>
            ) : backend.installed ? (
              <>
                <span className="train-backend-warn">原生后端包已安装，但当前加载失败</span>
                —— 训练会退回纯 JS 后端跑（慢约 3 倍）。
                {backend.reason && <span className="train-backend-reason">原因：{backend.reason}</span>}
                常见原因：原生 binding 没下载下来（服务器连不上 storage.googleapis.com）
                或与当前 Node 版本不匹配 —— 重装一次即可：
                <code>sudo -u lottery npm i @tensorflow/tfjs-node@^4.22.0 --no-save</code>
                ；或直接用纯 JS 训练：在配置文件里加 <code>LOTTERY_ALLOW_SLOW_TRAINING=1</code>。
              </>
            ) : (
              <>
                <strong>纯 JS（NodeJS 版）</strong> —— 功能一致，训练慢约 3 倍，单次推理快 5.6 倍。
                想要原生后端（训练快 3 倍）：<code>sudo -u lottery npm i @tensorflow/tfjs-node@^4.22.0 --no-save</code>
                （需能连 storage.googleapis.com；重新 npm ci 后要再装一次）
              </>
            )}
          </p>
        </div>
      </div>

      {error && <p className="collect-error train-message" role="alert">{error}</p>}
      {notice && <p className="train-notice train-message" role="status">{notice}</p>}

      <div className="train-grid">
        {games.map((game) => {
          const trained = game.modelReady;
          const isRunning = game.runningJobUuid !== null;
          const isStarting = pendingKey === `${game.code}|main`;
          const meta = game.meta;
          return (
            <article className="train-card" key={game.code}>
              <div className="train-card-head">
                <div>
                  <h3 className="train-card-name">{game.name}</h3>
                  <span className="train-card-code">{game.code}</span>
                </div>
                <span className={`train-badge ${isRunning ? 'running' : trained ? 'trained' : (game.modelExists || game.weightsExists) ? 'broken' : 'missing'}`}>
                  {isRunning
                    ? '训练中'
                    : trained
                      ? '已就绪'
                      : (game.modelExists || game.weightsExists) ? '不完整' : '未训练'}
                </span>
              </div>
              {isRunning && game.runningSince && (
                <p className="train-card-running">
                  已跑 {Math.max(0, Math.floor((Date.now() - Date.parse(game.runningSince)) / 60000))} 分钟
                  {' · '}
                  <a href={`/admin/train/${encodeURIComponent(game.runningJobUuid ?? '')}`}>看日志</a>
                </p>
              )}
              {meta ? (
                <dl className="train-card-meta">
                  <div><dt>轮数</dt><dd>{meta.epochs}（batch {meta.batchSize}）</dd></div>
                  <div>
                    <dt>最终损失</dt>
                    <dd>{meta.finalLoss !== null ? meta.finalLoss.toFixed(4) : '—'}</dd>
                  </div>
                  <div>
                    <dt>训练数据</dt>
                    <dd>
                      {meta.trainDraws !== null ? `${meta.trainDraws.toLocaleString('zh-CN')} 期` : '—'}
                      {meta.dataSnapshot ? ` · 至 ${meta.dataSnapshot}` : ''}
                    </dd>
                  </div>
                  <div><dt>训练时间</dt><dd>{formatDateTime(meta.trainedAt)}</dd></div>
                  <div><dt>版本</dt><dd><code>{meta.version}</code></dd></div>
                </dl>
              ) : (
                <dl className="train-card-meta">
                  <div><dt>模型</dt><dd>{formatBytes(game.modelSize)}</dd></div>
                  <div><dt>权重</dt><dd>{game.weightsExists ? '已生成' : '缺失'}</dd></div>
                  <div><dt>更新时间</dt><dd>{formatDateTime(game.updatedAt)}</dd></div>
                </dl>
              )}
              {game.modelExists !== game.weightsExists && (
                <p className="train-card-warn">
                  模型文件与权重必须<strong>成对</strong>存在（缺一个推理端就加载不了，会退回均匀分布）。
                  重新训练一次即可修复。
                </p>
              )}
              {game.hasSpecial && (
                <p className="train-card-running">
                  特别号区模型：
                  {game.specialModelReady
                    ? '已就绪（独立训练，已接入三路融合）'
                    : '未训练 —— 特别号目前只用贝叶斯 + 马尔可夫两路'}
                </p>
              )}
              <div className="train-card-actions">
                <button
                  type="button"
                  className="btn btn-collect"
                  onClick={() => void onStart(game, 'main')}
                  disabled={isRunning || pendingKey !== null}
                >
                  {isStarting ? '启动中…' : isRunning ? '训练中…' : trained ? '重新训练' : '开始训练'}
                </button>
                {game.hasSpecial && (
                  <button
                    type="button"
                    className="btn btn-collect"
                    onClick={() => void onStart(game, 'special')}
                    disabled={isRunning || pendingKey !== null}
                  >
                    {pendingKey === `${game.code}|special`
                      ? '启动中…'
                      : game.specialModelReady ? '重训特别号模型' : '训练特别号模型'}
                  </button>
                )}
                {trained && (
                  <>
                    <a
                      className="btn btn-collect"
                      href={`/app/games/${encodeURIComponent(game.code)}/predict`}
                    >
                      去生成号码分析
                    </a>
                    <a
                      className="btn btn-collect"
                      href={`/admin/train/export?game=${encodeURIComponent(game.code)}`}
                      download
                    >
                      下载模型
                    </a>
                    {game.specialModelReady && (
                      <a
                        className="btn btn-collect"
                        href={`/admin/train/export?game=${encodeURIComponent(game.code)}&zone=special`}
                        download
                      >
                        下载特别号模型
                      </a>
                    )}
                  </>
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
          <table className="draws table-cards">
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
                    <td data-label="任务编号"><code>{job.jobUuid.slice(0, 8)}</code></td>
                    <td data-label="彩种">{job.gameCode}</td>
                    <td data-label="状态">
                      <span className={badge.className}>{badge.label}</span>
                      {job.error && job.status === 'failed' && (
                        <span className="train-row-error" title={job.error}>{job.error}</span>
                      )}
                    </td>
                    <td className="num" data-label="轮数">{job.options.epochs ?? '—'}</td>
                    <td className="num" data-label="载入期数">
                      {job.trainDraws !== null ? job.trainDraws.toLocaleString('zh-CN') : '—'}
                    </td>
                    <td data-label="开始时间">{formatDateTime(job.startedAt)}</td>
                    <td className="num" data-label="耗时">{jobDuration(job.startedAt, job.finishedAt)}</td>
                    <td data-label="操作">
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
