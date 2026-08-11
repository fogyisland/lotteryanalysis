'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { registerAction, signInAction, type ActionResult } from './actions';

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending}>{pending ? '处理中…' : label}</button>;
}

export function LoginForm({ mode }: { mode: 'register' | 'signin' }) {
  const action = mode === 'register' ? registerAction : signInAction;
  const [state, formAction] = useActionState<ActionResult | null, FormData>(action, null);
  const labels = {
    register: { title: '注册管理员', submit: '注册', hint: '这是首次访问，请创建管理员账号' },
    signin:   { title: '登录',        submit: '登录', hint: '注册已关闭，请使用已有账号登录' },
  }[mode];

  return (
    <form action={formAction} className="login-form">
      <h1>{labels.title}</h1>
      <p className="muted">{labels.hint}</p>
      <label>邮箱 <input type="email" name="email" required autoComplete="email" /></label>
      <label>密码 <input type="password" name="password" required minLength={8} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} /></label>
      {state?.error && <p className="error" role="alert">{state.error}</p>}
      <Submit label={labels.submit} />
    </form>
  );
}
