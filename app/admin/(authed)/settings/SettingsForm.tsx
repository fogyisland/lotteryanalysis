'use client';

import { useState, useTransition } from 'react';
import { saveSettingsAction } from './actions';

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
  const [isPending, startTransition] = useTransition();

  function onSubmit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const r = await saveSettingsAction(formData);
      if (!r.ok) setError(r.error);
    });
  }

  return (
    <form action={onSubmit}>
      <fieldset>
        <legend>调度</legend>
        <label>
          每天采集时间（HH:MM，24h）：
          <input type="text" name="fireAt" defaultValue={defaults.fireAt} pattern="\d{2}:\d{2}" required />
        </label>
      </fieldset>

      <fieldset>
        <legend>报警</legend>
        <label>
          <input type="checkbox" name="enabled" defaultChecked={defaults.enabled} />
          启用 webhook 报警
        </label>
        <label>
          Webhook URL：
          <input type="url" name="webhookUrl" defaultValue={defaults.webhookUrl ?? ''} placeholder="https://" />
        </label>
      </fieldset>

      <fieldset>
        <legend>轮询间隔</legend>
        <label>
          日志轮询（50–60000 ms）：
          <input type="number" name="logPollMs" defaultValue={defaults.logPollMs} min={50} max={60000} required />
        </label>
        <label>
          心跳（50–60000 ms）：
          <input type="number" name="heartbeatMs" defaultValue={defaults.heartbeatMs} min={50} max={60000} required />
        </label>
      </fieldset>

      <button type="submit" disabled={isPending}>
        {isPending ? '保存中…' : '保存'}
      </button>
      {error && <p style={{ color: 'crimson' }}>保存失败：{error}</p>}
    </form>
  );
}