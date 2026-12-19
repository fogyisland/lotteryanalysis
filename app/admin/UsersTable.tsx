'use client';

import { Fragment, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { UserSummary } from '../../src/lib/auth/users';
import { SHARED_ERROR_LABELS } from './error-labels';
import {
  deleteUserAction, forceLogoutAction, resetPasswordAction, setUserRoleAction,
} from './(authed)/users/actions';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_user: '用户参数不合法',
  invalid_email: '邮箱格式不正确',
  password_too_short: '密码长度不足',
  email_taken: '该邮箱已被注册',
  not_found: '用户不存在或已被删除',
  last_admin: '至少需要保留一名管理员',
  self_delete: '不能删除当前登录账号',
  self_role: '不能修改当前登录账号的角色',
};

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function UsersTable({
  users,
  currentUserId,
}: {
  users: UserSummary[];
  currentUserId: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [resetUserId, setResetUserId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const runAction = (userId: number, action: () => Promise<{ ok: boolean; error?: string }>, successText: string) => {
    setError(null);
    setNotice(null);
    setPendingId(userId);
    startTransition(async () => {
      try {
        const result = await action();
        setPendingId(null);
        if (!result.ok) {
          setError(ERROR_LABELS[result.error ?? ''] ?? '操作失败');
          return;
        }
        setNotice(successText);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onToggleRole = (user: UserSummary) => {
    const nextRole = user.role === 'admin' ? 'member' : 'admin';
    const label = nextRole === 'admin' ? '设为管理员' : '降为成员';
    if (!confirm(`确认将 ${user.email} ${label}？`)) return;
    runAction(
      user.id,
      () => setUserRoleAction(user.id, nextRole),
      `${user.email} 已${nextRole === 'admin' ? '设为管理员' : '降为成员'}`,
    );
  };

  const onDelete = (user: UserSummary) => {
    if (!confirm(`确认删除用户 ${user.email}？\n该账号将无法登录，其历史任务记录会保留但不再关联账号。`)) return;
    runAction(
      user.id,
      () => deleteUserAction(user.id),
      `${user.email} 已删除`,
    );
  };

  const onForceLogout = (user: UserSummary) => {
    if (!confirm(`确认强制 ${user.email} 下线？\n该用户当前所有浏览器会话会立即失效，需要重新登录。`)) return;
    runAction(
      user.id,
      () => forceLogoutAction(user.id),
      `${user.email} 已被强制下线`,
    );
  };

  return (
    <>
      {error && <p className="collect-error" role="alert">{error}</p>}
      {notice && <p className="save-success" role="status">{notice}</p>}

      <div className="table-wrap">
        <table className="draws admin-users-table table-cards">
          <thead>
            <tr>
              <th>ID</th>
              <th>邮箱</th>
              <th>角色</th>
              <th>注册时间</th>
              <th>最近登录</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const isSelf = user.id === currentUserId;
              const busy = (isPending && pendingId === user.id) || resetUserId === user.id;
              return (
                <Fragment key={user.id}>
                  <tr className={isSelf ? 'is-current-user' : undefined}>
                    <td className="num" data-label="ID">{user.id}</td>
                    <td data-label="邮箱">
                      <strong>{user.email}</strong>
                      {isSelf && <span className="user-self-tag">当前账号</span>}
                    </td>
                    <td data-label="角色">
                      <span className={`admin-badge ${user.role === 'admin' ? 'live' : ''}`}>
                        {user.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </td>
                    <td data-label="注册时间">{formatDateTime(user.created_at)}</td>
                    <td data-label="最近登录">{formatDateTime(user.last_login_at)}</td>
                    <td data-label="操作">
                      <span className="row-actions">
                        <button
                          type="button"
                          className="btn btn-collect"
                          onClick={() => onToggleRole(user)}
                          disabled={busy || isSelf}
                          title={isSelf ? '不能修改当前账号角色' : undefined}
                        >
                          {user.role === 'admin' ? '降为成员' : '设为管理员'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-collect"
                          onClick={() => setResetUserId(resetUserId === user.id ? null : user.id)}
                          disabled={busy}
                        >
                          {resetUserId === user.id ? '收起' : '重置密码'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-collect"
                          onClick={() => onForceLogout(user)}
                          disabled={busy}
                          title="使该用户所有登录会话失效"
                        >
                          强制下线
                        </button>
                        <button
                          type="button"
                          className="btn btn-collect btn-danger"
                          onClick={() => onDelete(user)}
                          disabled={busy || isSelf}
                          title={isSelf ? '不能删除当前账号' : undefined}
                        >
                          {busy ? '处理中…' : '删除'}
                        </button>
                      </span>
                    </td>
                  </tr>
                  {resetUserId === user.id && (
                    <tr className="admin-user-edit-row">
                      <td colSpan={6}>
                        <ResetPasswordForm
                          userId={user.id}
                          email={user.email}
                          onCancel={() => setResetUserId(null)}
                          onSaved={(message) => {
                            setResetUserId(null);
                            setNotice(message);
                            router.refresh();
                          }}
                          onError={(message) => setError(message)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ResetPasswordForm({
  userId,
  email,
  onCancel,
  onSaved,
  onError,
}: {
  userId: number;
  email: string;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [isPending, startTransition] = useTransition();

  const onSubmit = () => {
    if (password.length < 8) {
      onError('密码至少需要 8 位');
      return;
    }
    startTransition(async () => {
      try {
        const result = await resetPasswordAction(userId, password);
        if (!result.ok) {
          onError(ERROR_LABELS[result.error] ?? '重置失败');
          return;
        }
        setPassword('');
        onSaved(`已重置 ${email} 的密码，其所有登录会话已失效`);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        onError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <div className="admin-user-edit-form">
      <p className="admin-draw-edit-title">
        为 <strong>{email}</strong> 设置新密码
      </p>
      <div className="settings-inline-form">
        <label className="admin-filter-field">
          <span>新密码（至少 8 位）</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        <button type="button" className="btn" onClick={onSubmit} disabled={isPending}>
          {isPending ? '重置中…' : '确认重置'}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={isPending}>取消</button>
      </div>
    </div>
  );
}
