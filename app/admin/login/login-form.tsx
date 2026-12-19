'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { registerAction, signInAction, type ActionResult } from './actions';

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? (<><span className="spinner" aria-hidden="true" />处理中…</>) : label}
    </button>
  );
}

const ERROR_LABELS: Record<string, string> = {
  bad_credentials: '邮箱或密码不正确',
  email_taken: '该邮箱已注册，请直接登录',
  password_too_short: '密码至少需要 8 位',
  invalid_email: '请输入有效的邮箱地址',
  too_many_attempts: '尝试次数过多，请稍后再试',
  signin_failed: '登录失败，请稍后重试',
  register_failed: '注册失败，请稍后重试',
  setup_required: '系统尚未完成初始化 —— 请先用初始化向导创建管理员账号',
};

export function LoginForm({
  initialMode = 'signin',
  setupRequired = false,
  nextPath = '',
}: {
  initialMode?: 'register' | 'signin';
  /**
   * 初始化向导还没走完。此时只显示登录（并提示去向导）：
   * 「第一个注册者自动成为管理员」这条规则在公开注册上就是接管漏洞，
   * 未初始化时账号只能由向导第 ② 页创建。
   */
  setupRequired?: boolean;
  nextPath?: string;
}) {
  const [mode, setMode] = useState<'register' | 'signin'>(setupRequired ? 'signin' : initialMode);
  const action = mode === 'register' ? registerAction : signInAction;
  const [state, formAction] = useActionState<ActionResult | null, FormData>(action, null);

  // 每次切换模式都重新挂载 form，清掉上一个模式的错误状态
  const formKey = mode;
  const labels = mode === 'register'
    ? { title: '创建个人账号', submit: '注册并进入', hint: '注册即可使用个人空间的数据与分析功能。' }
    : { title: '登录个人空间', submit: '登录', hint: '使用你的邮箱与密码登录。' };

  return (
    <div className="login-form-wrap">
      <form key={formKey} action={formAction} className="login-form">
        {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
        <h1>{labels.title}</h1>
        <p className="muted">{labels.hint}</p>
        <label>邮箱地址<input type="email" name="email" required autoComplete="email" /></label>
        <label>
          密码
          <input
            type="password" name="password" required minLength={8}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          />
          {mode === 'register' && <span className="field-hint">至少 8 位。</span>}
        </label>
        {state?.error && (
          <p className="error" role="alert">
            {ERROR_LABELS[state.error] ?? '操作失败，请重试'}
          </p>
        )}
        <Submit label={labels.submit} />
      </form>
      {setupRequired ? (
        <p className="login-forgot">
          系统还没完成初始化：请先打开 <Link href="/setup">初始化向导</Link> 创建管理员账号
          （需要服务器上的初始化口令）。
        </p>
      ) : (
        <p className="login-switch">
          {mode === 'register' ? '已有账号？' : '还没有账号？'}
          <button type="button" onClick={() => setMode(mode === 'register' ? 'signin' : 'register')}>
            {mode === 'register' ? '去登录' : '免费注册'}
          </button>
        </p>
      )}
      {mode === 'signin' && (
        <p className="login-forgot">
          忘记密码？站内没有自助找回 —— 请联系<strong>站点管理员</strong>在后台「用户管理」中重置密码
          （重置会同时吊销旧的登录会话）。
        </p>
      )}
    </div>
  );
}
