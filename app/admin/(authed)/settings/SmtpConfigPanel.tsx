'use client';

import { useState, useTransition } from 'react';
import { saveSmtpConfigAction, sendSmtpTestAction } from './actions';
import { NOTIFY_EVENTS, NOTIFY_EVENT_LABELS } from '../../../../src/lib/notify/types';
import type { NotifyEvent } from '../../../../src/lib/notify/types';
import type { SmtpConfig } from '../../../../src/lib/settings';

function blankConfig(): SmtpConfig {
  return {
    enabled: false, host: '', port: 587, secure: false,
    user: '', pass: '', from: '', to: [], events: ['test'],
  };
}

export function SmtpConfigPanel({ defaults }: { defaults: SmtpConfig }) {
  const [cfg, setCfg] = useState<SmtpConfig>(defaults);
  const [recipients, setRecipients] = useState(defaults.to.join('\n'));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function update(patch: Partial<SmtpConfig>): void {
    setCfg((c) => ({ ...c, ...patch }));
    setSaved(false);
  }

  function toggleEvent(ev: NotifyEvent): void {
    setCfg((c) => ({
      ...c,
      events: c.events.includes(ev) ? c.events.filter((e) => e !== ev) : [...c.events, ev],
    }));
    setSaved(false);
  }

  function onSave(): void {
    setError(null);
    setSaved(false);
    const payload: SmtpConfig = {
      ...cfg,
      to: recipients.split(/[\n,;，；]/).map((x) => x.trim()).filter(Boolean),
    };
    startTransition(async () => {
      const r = await saveSmtpConfigAction(JSON.stringify(payload));
      if (r.ok) setSaved(true);
      else setError(r.error);
    });
  }

  function onTest(): void {
    setTestMsg(null);
    startTransition(async () => {
      const r = await sendSmtpTestAction();
      setTestMsg(r.ok ? '测试邮件已发送' : `发送失败：${r.error}`);
    });
  }

  return (
    <section className="smtp-panel" aria-labelledby="smtp-heading">
      <div className="section-heading">
        <div>
          <h3 id="smtp-heading">邮件通知（SMTP）</h3>
          <p>配置后，订阅的事件会同时发送到下面的收件人邮箱。</p>
        </div>
      </div>

      <label className="switch-row">
        <input
          type="checkbox"
          checked={cfg.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        启用邮件通知
      </label>

      <div className="smtp-grid">
        <label>
          SMTP 服务器
          <input
            type="text"
            value={cfg.host}
            placeholder="smtp.example.com"
            onChange={(e) => update({ host: e.target.value })}
          />
        </label>
        <label>
          端口
          <input
            type="number"
            min={1}
            max={65535}
            value={cfg.port}
            onChange={(e) => update({ port: Number(e.target.value) })}
          />
        </label>
        <label>
          用户名
          <input
            type="text"
            value={cfg.user}
            autoComplete="off"
            onChange={(e) => update({ user: e.target.value })}
          />
        </label>
        <label>
          密码
          <input
            type="password"
            value={cfg.pass}
            placeholder={defaults.pass ? '已保存，留空则不修改' : '邮箱密码或授权码'}
            autoComplete="new-password"
            onChange={(e) => update({ pass: e.target.value })}
          />
        </label>
        <label>
          发件人地址
          <input
            type="email"
            value={cfg.from}
            placeholder="noreply@example.com"
            onChange={(e) => update({ from: e.target.value })}
          />
        </label>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={cfg.secure}
            onChange={(e) => update({ secure: e.target.checked })}
          />
          SSL/TLS（465 端口通常勾选，587 通常不勾选）
        </label>
      </div>

      <label className="smtp-recipients">
        收件人（每行一个，或用逗号分隔）
        <textarea
          rows={3}
          value={recipients}
          placeholder={'admin@example.com\nteam@example.com'}
          onChange={(e) => setRecipients(e.target.value)}
        />
      </label>

      <fieldset className="smtp-events">
        <legend>订阅事件</legend>
        <div>
          {NOTIFY_EVENTS.map((ev) => (
            <label key={ev} className="event-chip">
              <input
                type="checkbox"
                checked={cfg.events.includes(ev)}
                onChange={() => toggleEvent(ev)}
              />
              {NOTIFY_EVENT_LABELS[ev]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="settings-actions">
        <button type="button" className="btn" disabled={isPending} onClick={onSave}>
          {isPending ? '处理中…' : '保存邮件配置'}
        </button>
        <button type="button" className="btn" disabled={isPending || !cfg.enabled} onClick={onTest}>
          发送测试邮件
        </button>
        {saved && <span className="save-success" role="status">邮件配置已保存</span>}
        {error && <span className="collect-error" role="alert">保存失败：{error}</span>}
        {testMsg && (
          <span className={testMsg.startsWith('发送失败') ? 'collect-error' : 'save-success'} role="status">
            {testMsg}
          </span>
        )}
      </div>
    </section>
  );
}
