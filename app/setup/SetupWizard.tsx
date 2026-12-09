'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import {
  setupAdminAction, setupNotifyAction, finishSetupAction,
  type SetupResult, type NotifySetupResult,
} from './actions';

const SETUP_ERRORS: Record<string, string> = {
  password_mismatch: '两次输入的密码不一致',
  password_too_short: '密码至少需要 8 位',
  invalid_email: '请输入有效的邮箱地址',
  email_taken: '该邮箱已注册',
  already_initialized: '系统已完成初始化',
  too_many_attempts: '尝试次数过多，请稍后再试',
  unknown: '操作失败，请重试',
};

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="setup-submit" disabled={pending}>
      {pending ? (<><span className="spinner" aria-hidden="true" />处理中…</>) : label}
    </button>
  );
}

const STEPS = [
  { n: 1, label: '创建管理员' },
  { n: 2, label: '通知配置' },
];

export function SetupWizard() {
  const [step, setStep] = useState<1 | 2>(1);
  const [adminState, adminAction] = useActionState<SetupResult | null, FormData>(setupAdminAction, null);
  const [notifyState, notifyAction] = useActionState<NotifySetupResult | null, FormData>(setupNotifyAction, null);

  useEffect(() => {
    if (adminState?.ok) setStep(2);
  }, [adminState]);

  return (
    <div className="setup-wizard">
      <ol className="setup-steps" aria-label="初始化步骤">
        {STEPS.map((s) => (
          <li key={s.n} className={s.n === step ? 'active' : s.n < step ? 'done' : ''}>
            <span>{s.n < step ? '✓' : s.n}</span>
            {s.label}
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <form action={adminAction} className="setup-form">
          <h2>创建管理员账号</h2>
          <p className="muted">这是系统第一个账号，将拥有后台管理权限。之后的注册用户均为普通成员。</p>
          <label>邮箱地址<input type="email" name="email" required autoComplete="email" placeholder="admin@example.com" /></label>
          <label>密码<input type="password" name="password" required minLength={8} autoComplete="new-password" placeholder="至少 8 位" /></label>
          <label>确认密码<input type="password" name="confirm" required minLength={8} autoComplete="new-password" /></label>
          {adminState && !adminState.ok && (
            <p className="error" role="alert">{SETUP_ERRORS[adminState.error] ?? '操作失败'}</p>
          )}
          <Submit label="创建管理员并继续" />
        </form>
      ) : (
        <form action={notifyAction} className="setup-form">
          <h2>配置通知（可选）</h2>
          <p className="muted">
            可以稍后在「管理后台 → 设置」中修改。留空即可跳过。
          </p>

          <fieldset>
            <legend>企业微信群机器人</legend>
            <label>
              Webhook URL
              <input type="url" name="wecomUrl" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." />
            </label>
          </fieldset>

          <fieldset>
            <legend>邮件通知（SMTP）</legend>
            <div className="setup-field-grid">
              <label>SMTP 服务器<input type="text" name="smtpHost" placeholder="smtp.example.com" /></label>
              <label>端口<input type="number" name="smtpPort" defaultValue={587} /></label>
              <label>用户名<input type="text" name="smtpUser" autoComplete="off" /></label>
              <label>密码 / 授权码<input type="password" name="smtpPass" autoComplete="new-password" /></label>
              <label>发件人<input type="email" name="smtpFrom" placeholder="noreply@example.com" /></label>
              <label>收件人<input type="text" name="smtpTo" placeholder="admin@example.com, team@example.com" /></label>
            </div>
          </fieldset>

          {notifyState && !notifyState.ok && (
            <p className="error" role="alert">
              {notifyState.error === 'invalid_wecom' ? '企业微信 Webhook 地址无效' : '邮件配置无效'}
            </p>
          )}
          <div className="setup-actions">
            <Submit label="保存并进入个人空间" />
            <button type="submit" formAction={finishSetupAction} className="setup-skip">跳过，稍后配置</button>
          </div>
        </form>
      )}
    </div>
  );
}
