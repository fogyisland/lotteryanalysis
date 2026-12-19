'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createUserAction } from './(authed)/users/actions';
import { SHARED_ERROR_LABELS } from './error-labels';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_user: '角色参数不合法',
  invalid_email: '邮箱格式不正确',
  password_too_short: '密码至少需要 8 位',
  email_taken: '该邮箱已被注册',
};

export function CreateUserForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('member');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const onSubmit = () => {
    setError(null);
    setNotice(null);
    if (!email.trim()) {
      setError('请填写邮箱');
      return;
    }
    if (password.length < 8) {
      setError(ERROR_LABELS.password_too_short ?? '密码至少需要 8 位');
      return;
    }
    startTransition(async () => {
      try {
        const result = await createUserAction({ email: email.trim(), password, role });
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(`已创建用户 ${email.trim()}（${role === 'admin' ? '管理员' : '成员'}）`);
        setEmail('');
        setPassword('');
        setRole('member');
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="create-user-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="create-user-heading">新建用户</h3>
          <p className="muted">
            管理员可直接创建账号并指定角色；被设为管理员的账号可立即访问后台。
          </p>
        </div>
      </div>
      <div className="settings-grid-3">
        <label className="admin-filter-field">
          <span>邮箱</span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            autoComplete="off"
          />
        </label>
        <label className="admin-filter-field">
          <span>初始密码（至少 8 位）</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <label className="admin-filter-field">
          <span>角色</span>
          <select value={role} onChange={(event) => setRole(event.target.value)}>
            <option value="member">普通成员</option>
            <option value="admin">管理员</option>
          </select>
        </label>
      </div>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={onSubmit} disabled={isPending}>
          {isPending ? '创建中…' : '创建用户'}
        </button>
      </div>
      {error && <p className="collect-error" role="alert">{error}</p>}
      {notice && <p className="save-success" role="status">{notice}</p>}
    </section>
  );
}
