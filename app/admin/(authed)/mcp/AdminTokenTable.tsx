'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { adminRevokeMcpTokenAction } from './actions';
import { SESSION_EXPIRED_LABEL } from '../../error-labels';

const ERROR_LABELS: Record<string, string> = {
  no_session: SESSION_EXPIRED_LABEL,
  forbidden: '当前账号无权吊销令牌',
  not_found: '令牌不存在或已被吊销',
  unknown: '操作失败，请稍后重试',
};

export interface AdminTokenRow {
  id: number;
  email: string;
  role: string;
  label: string;
  scope: 'query' | 'manage';
  tokenPrefix: string;
  status: 'active' | 'revoked';
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export function AdminTokenTable({ tokens }: { tokens: AdminTokenRow[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const onRevoke = (id: number) => {
    if (!window.confirm('确认强制吊销该用户的 MCP 令牌？吊销后立即生效。')) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await adminRevokeMcpTokenAction(id);
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  if (tokens.length === 0) {
    return (
      <div className="empty">
        <strong className="empty-title">还没有任何 MCP 令牌</strong>
        <span className="empty-text">用户在个人空间「MCP 令牌」页自助生成后会出现在这里。</span>
      </div>
    );
  }

  return (
    <>
      {error && <p className="collect-error" role="alert">{error}</p>}
      <div className="table-wrap">
        <table className="draws">
          <thead>
            <tr>
              <th>持有人</th>
              <th>角色</th>
              <th>名称</th>
              <th>级别</th>
              <th>前缀</th>
              <th>创建时间</th>
              <th>到期时间</th>
              <th>最近使用</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((token) => (
              <tr key={token.id}>
                <td><strong>{token.email}</strong></td>
                <td>{token.role === 'admin' ? '管理员' : '成员'}</td>
                <td>{token.label}</td>
                <td>
                  <span className={`admin-badge ${token.scope === 'manage' ? 'error' : 'live'}`}>
                    {token.scope === 'manage' ? '管理级' : '查询级'}
                  </span>
                </td>
                <td><code>{token.tokenPrefix}…</code></td>
                <td>{token.createdAt}</td>
                <td>{token.expiresAt}</td>
                <td>{token.lastUsedAt ?? '—'}</td>
                <td>{token.status === 'active' ? '生效中' : '已吊销'}</td>
                <td>
                  {token.status === 'active' ? (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => onRevoke(token.id)}
                      disabled={isPending}
                    >
                      吊销
                    </button>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
