'use client';

import { useState, useTransition } from 'react';
import { saveSettingsAction } from './actions';
import { SHARED_ERROR_LABELS } from '../../error-labels';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_fire_at: '每日采集时间不合法（使用 24 小时制，如 22:00）',
  invalid_webhook_url: 'Webhook URL 需以 http:// 或 https:// 开头',
  invalid_interval: '轮询间隔需为 50–60000 之间的整数毫秒',
};

export interface SettingsFormProps {
  defaults: {
    fireAt: string;
    enabled: boolean;
    webhookUrl: string | null;
    logPollMs: number;
    heartbeatMs: number;
  };
}

export function SettingsForm({ defaults }: SettingsFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [isPending, startTransition] = useTransition();

  function onSubmit(formData: FormData) {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      try {
        const r = await saveSettingsAction(formData);
        if (!r.ok) setError(ERROR_LABELS[r.error] ?? ERROR_LABELS.unknown!);
        else setSaved(true);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  }

  return (
    <form action={onSubmit}>
      <fieldset>
        <legend>调度</legend>
        <label>
          每日采集时间
          <input type="text" name="fireAt" defaultValue={defaults.fireAt} pattern="\d{2}:\d{2}" required />
          <span className="field-hint">使用 24 小时制，例如 22:00（各彩种 21:15–21:30 开奖，抓当天数据要等开奖之后）。</span>
        </label>
      </fieldset>

      <fieldset>
        <legend>报警</legend>
        <label>
          <input type="checkbox" name="enabled" defaultChecked={defaults.enabled} />
          启用通用 Webhook 报警
        </label>
        <label>
          Webhook URL：
          <input type="url" name="webhookUrl" defaultValue={defaults.webhookUrl ?? ''} placeholder="https://" />
          <span className="field-hint">发送原始 JSON 事件。企业微信群机器人请在下方单独配置。</span>
        </label>
      </fieldset>

      <fieldset>
        <legend>轮询间隔</legend>
        <label>
          日志更新间隔（50–60000 毫秒）：
          <input type="number" name="logPollMs" defaultValue={defaults.logPollMs} min={50} max={60000} required />
        </label>
        <label>
          调度心跳（50–60000 毫秒）：
          <input type="number" name="heartbeatMs" defaultValue={defaults.heartbeatMs} min={50} max={60000} required />
        </label>
      </fieldset>

      <div className="settings-actions">
        <button className="btn" type="submit" disabled={isPending}>
        {isPending ? '保存中…' : '保存常规设置'}
      </button>
      {saved && <span className="save-success" role="status">设置已保存</span>}
      {error && <p className="collect-error" role="alert">保存失败：{error}</p>}
      </div>
    </form>
  );
}
