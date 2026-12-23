'use client';

import { useState, useTransition } from 'react';
import { saveSmtpConfigAction, sendSmtpTestAction } from './actions';
import { NOTIFY_EVENTS, NOTIFY_EVENT_LABELS } from '../../../../src/lib/notify/types';
import type { NotifyEvent } from '../../../../src/lib/notify/types';
import type { SmtpConfig } from '../../../../src/lib/settings';
import { SHARED_ERROR_LABELS } from '../../error-labels';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_payload: '邮件配置格式不正确，请刷新页面重试',
  invalid_channel: '邮件配置不合法（主机、端口、发件人、收件人需填写正确）',
  not_configured: '请先启用 SMTP 并填写主机与收件人，再发送测试邮件',
  send_failed: '发送失败，请检查 SMTP 配置与服务端日志',
};

function blankConfig(): SmtpConfig {
  return {
    enabled: false, host: '', port: 587, secure: false,
    user: '', pass: '', from: '', to: [], events: ['test'],
    allowSelfSigned: false,
  };
}

export function SmtpConfigPanel({
  defaults,
  hasPassword = false,
}: {
  /**
   * ⚠ 这里的 `defaults.pass` **必须是空串**。
   *
   * 组件是客户端组件，props 会被序列化进 RSC/HTML 载荷 —— 传明文密码进去
   * 等于把 SMTP 密码发给每一个能打开这个页面的人（界面用 type=password
   * 遮不住 DOM 里的 value）。真正的密码只留在服务端（settings 表 + 通知发送）。
   */
  defaults: SmtpConfig;
  /** 服务端是否已经存过密码（只用来决定输入框的 placeholder）。 */
  hasPassword?: boolean;
}) {
  const [cfg, setCfg] = useState<SmtpConfig>(defaults);
  // 密码单独一个 state，初值永远是空：留空 = 不修改（服务端会沿用已存的）。
  const [pass, setPass] = useState('');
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
      pass,
      to: recipients.split(/[\n,;，；]/).map((x) => x.trim()).filter(Boolean),
    };
    startTransition(async () => {
      try {
        const r = await saveSmtpConfigAction(JSON.stringify(payload));
        if (r.ok) {
          setSaved(true);
          // 与代理一致：保存成功后清空密码框，别让明文停在浏览器里。
          setPass('');
        } else {
          setError(ERROR_LABELS[r.error] ?? ERROR_LABELS.unknown!);
          setSaved(false);
        }
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
        setSaved(false);
      }
    });
  }

  function onTest(): void {
    setTestMsg(null);
    startTransition(async () => {
      try {
        const r = await sendSmtpTestAction();
        setTestMsg(r.ok ? '测试邮件已发送' : `发送失败：${ERROR_LABELS[r.error] ?? ERROR_LABELS.unknown!}`);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setTestMsg('请求失败，请稍后重试');
      }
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
            value={pass}
            placeholder={hasPassword ? '已保存，留空则不修改' : '邮箱密码或授权码'}
            autoComplete="new-password"
            onChange={(e) => { setPass(e.target.value); setSaved(false); }}
          />
          {/* 密码框本身永远空白（服务端不下发明文）。「留空=不改」必须写成
              可见文字：placeholder 一输入就消失，而这里恰恰是「什么都不输入」
              才会有意义 —— 读屏也不会把 placeholder 当说明念出来。 */}
          {hasPassword && (
            <span className="field-hint">已保存过密码，留空则不修改</span>
          )}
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
        <label className="switch-row">
          <input
            type="checkbox"
            checked={cfg.allowSelfSigned === true}
            onChange={(e) => update({ allowSelfSigned: e.target.checked })}
          />
          允许自签名证书（仅内网自建邮件服务器需要；勾选后无法防范中间人）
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
