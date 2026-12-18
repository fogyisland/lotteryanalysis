'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { saveTrainPlanAction, toggleTrainPlanAction } from './actions';
import type { TrainActionError } from './actions';
import { SESSION_EXPIRED_LABEL } from '../../error-labels';

/** 可编辑的训练预设。 */
export interface TrainPlanEditView {
  code: string;
  name: string;
  enabled: boolean;
  epochs: number;
  batchSize: number;
  /** 限定彩种；空数组 = 全部彩种。 */
  games: string[];
  /** 触发时刻 HH:mm；空 = 不自动触发。 */
  fireAt: string;
  /** 每周哪几天（0=周日）；null = 不限定。 */
  fireDays: number[] | null;
}

export interface TrainPlanGameOption {
  code: string;
  name: string;
}

const WEEKDAYS = [
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
  { value: 0, label: '日' },
];

const ERROR_MESSAGES: Record<TrainActionError, string> = {
  no_session: SESSION_EXPIRED_LABEL,
  forbidden: '只有管理员可以修改训练预设。',
  unknown_game: '未知彩种，请求已拒绝。',
  invalid_epochs: '轮数或批大小不合法（轮数 1–500，批大小 1–1024）。',
  unknown_plan: '训练预设不存在。',
  job_running: '已有训练任务在运行（服务器串行执行，同时只训一个彩种）。',
  spawn_failed: '训练进程启动失败，请查看服务器日志。',
  not_found: '训练任务不存在。',
  not_running: '任务已经结束，无需取消。',
  kill_failed: '取消训练进程失败，请稍后重试。',
  invalid_params: '参数不合法（检查触发时刻与星期设置）。',
  queue_active: '已有顺序训练在进行，请先停止或等它跑完。',
  unknown: '操作失败，请查看服务器日志。',
};

interface DraftState {
  name: string;
  epochs: string;
  batchSize: string;
  games: string[];
  fireAt: string;
  fireDays: number[] | null;
  enabled: boolean;
}

function toDraft(plan: TrainPlanEditView): DraftState {
  return {
    name: plan.name,
    epochs: String(plan.epochs),
    batchSize: String(plan.batchSize),
    games: [...plan.games],
    fireAt: plan.fireAt,
    fireDays: plan.fireDays === null ? null : [...plan.fireDays],
    enabled: plan.enabled,
  };
}

export function TrainPlanEditor({
  plans,
  games,
}: {
  plans: TrainPlanEditView[];
  games: TrainPlanGameOption[];
}) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<Record<string, DraftState>>(() =>
    Object.fromEntries(plans.map((plan) => [plan.code, toDraft(plan)])),
  );
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const update = (code: string, patch: Partial<DraftState>): void => {
    setDrafts((prev) => ({ ...prev, [code]: { ...prev[code]!, ...patch } }));
  };

  const onSave = async (plan: TrainPlanEditView): Promise<void> => {
    if (pending !== null) return;
    const draft = drafts[plan.code]!;
    const epochs = Number(draft.epochs);
    const batchSize = Number(draft.batchSize);
    if (!Number.isInteger(epochs) || epochs < 1 || epochs > 500) {
      setError('轮数必须是 1–500 的整数。');
      return;
    }
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1024) {
      setError('批大小必须是 1–1024 的整数。');
      return;
    }

    setError(null);
    setNotice(null);
    setPending(plan.code);
    try {
      const result = await saveTrainPlanAction({
        code: plan.code,
        name: draft.name,
        enabled: draft.enabled,
        epochs,
        batchSize,
        games: draft.games,
        fireAt: draft.fireAt,
        fireDays: draft.fireDays,
      });
      if (result.ok) {
        setNotice(`预设「${draft.name || plan.code}」已保存。`);
        router.refresh();
      } else {
        setError(ERROR_MESSAGES[result.error] ?? ERROR_MESSAGES.unknown);
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPending(null);
    }
  };

  const onToggle = async (plan: TrainPlanEditView): Promise<void> => {
    if (pending !== null) return;
    setError(null);
    setNotice(null);
    setPending(plan.code);
    try {
      const result = await toggleTrainPlanAction(plan.code, !plan.enabled);
      if (result.ok) {
        setNotice(`预设「${plan.name}」已${result.ok && !plan.enabled ? '启用' : '停用'}。`);
        router.refresh();
      } else {
        setError(ERROR_MESSAGES[result.error] ?? ERROR_MESSAGES.unknown);
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="train-plan-editor">
      {error && <p className="form-error">{error}</p>}
      {notice && <p className="form-notice">{notice}</p>}

      {plans.map((plan) => {
        const draft = drafts[plan.code]!;
        const days = draft.fireDays;
        const allDays = days === null || days.length === WEEKDAYS.length;
        const allGames = draft.games.length === games.length;
        return (
          <section key={plan.code} className="settings-card train-plan-card">
            <div className="settings-card-head">
              <div>
                <h3>
                  {plan.name}
                  <span className={`train-plan-state${plan.enabled ? ' on' : ''}`}>
                    {plan.enabled ? '已启用' : '已停用'}
                  </span>
                </h3>
                <p className="muted">
                  预设代码 <code>{plan.code}</code> —— 手动按预设启动与周计划自动触发都用这一份配置。
                </p>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => { void onToggle(plan); }}
                disabled={pending !== null}
              >
                {plan.enabled ? '停用' : '启用'}
              </button>
            </div>

            <div className="settings-inline-form train-plan-fields">
              <label className="admin-filter-field">
                <span>名称</span>
                <input
                  type="text"
                  value={draft.name}
                  maxLength={64}
                  onChange={(event) => update(plan.code, { name: event.target.value })}
                />
              </label>
              <label className="admin-filter-field">
                <span>训练轮数</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={draft.epochs}
                  onChange={(event) => update(plan.code, { epochs: event.target.value })}
                />
              </label>
              <label className="admin-filter-field">
                <span>批大小</span>
                <input
                  type="number"
                  min={1}
                  max={1024}
                  value={draft.batchSize}
                  onChange={(event) => update(plan.code, { batchSize: event.target.value })}
                />
              </label>
              <label className="admin-filter-field">
                <span>自动执行时刻</span>
                <input
                  type="time"
                  value={draft.fireAt}
                  onChange={(event) => update(plan.code, { fireAt: event.target.value })}
                />
              </label>
              <button
                type="button"
                className="btn"
                onClick={() => { void onSave(plan); }}
                disabled={pending !== null}
              >
                {pending === plan.code ? '保存中…' : '保存'}
              </button>
            </div>

            <div className="settings-inline-form">
              {/*
                每周几天是一组复选框，不能用一个 <label> 套住：label 只能关联
                一个控件，读屏只会念「每周哪几天」，点文字还会意外勾上第一个
                复选框。用 fieldset + legend 才是这一组正确的语义容器。
              */}
              <fieldset className="admin-filter-field train-plan-group">
                <legend>每周哪几天</legend>
                <div className="train-plan-group-head">
                  <p className="muted">
                    留空 = 每天；不填「自动执行时刻」则这一组不生效（不会自动触发）。
                  </p>
                  <button
                    type="button"
                    className="btn btn-link"
                    onClick={() => update(plan.code, { fireDays: null })}
                    disabled={pending !== null || days === null}
                  >
                    设为每天
                  </button>
                </div>
                <div className="train-plan-days">
                  {WEEKDAYS.map((day) => {
                    const selected = days === null || days.includes(day.value);
                    return (
                      <label
                        key={day.value}
                        className={`train-plan-day${selected ? ' checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) => {
                            const current = days === null
                              ? WEEKDAYS.map((d) => d.value)
                              : [...days];
                            const next = event.target.checked
                              ? [...current, day.value].sort((a, b) => a - b)
                              : current.filter((d) => d !== day.value);
                            update(plan.code, { fireDays: next });
                          }}
                        />
                        <span>周{day.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>

            <div className="settings-inline-form">
              <fieldset className="admin-filter-field train-plan-group">
                <legend>限定彩种</legend>
                <div className="train-plan-group-head">
                  <p className="muted">
                    不勾 = 全部彩种。勾上的只在这一组里训练。
                  </p>
                  <span className="train-plan-group-actions">
                    <button
                      type="button"
                      className="btn btn-link"
                      onClick={() => update(plan.code, { games: games.map((g) => g.code) })}
                      disabled={pending !== null || allGames}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="btn btn-link"
                      onClick={() => update(plan.code, { games: [] })}
                      disabled={pending !== null || draft.games.length === 0}
                    >
                      清空
                    </button>
                  </span>
                </div>
                <div className="train-plan-days">
                  {games.map((game) => {
                    const selected = draft.games.includes(game.code);
                    return (
                      <label
                        key={game.code}
                        className={`train-plan-day${selected ? ' checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...draft.games, game.code]
                              : draft.games.filter((code) => code !== game.code);
                            update(plan.code, { games: next });
                          }}
                        />
                        <span>{game.name}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>

            <p className="train-plan-summary muted">
              摘要：{draft.epochs || '—'} 轮 · 批 {draft.batchSize || '—'} ·
              {' '}{draft.games.length === 0 ? '全部彩种' : `限定 ${draft.games.length} 个彩种`} ·
              {' '}{draft.fireAt ? `每天 ${draft.fireAt} 自动执行` : '不自动执行'}
              {days !== null && !allDays ? ` · 仅周${days.map((d) => WEEKDAYS.find((w) => w.value === d)?.label ?? d).join('')}` : ''}
            </p>
          </section>
        );
      })}
    </div>
  );
}
