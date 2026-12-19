'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createMcpTokenAction, revokeMcpTokenAction } from './actions';
import {
  DEFAULT_TOKEN_TTL_DAYS,
  MAX_TOKEN_TTL_DAYS,
  MIN_TOKEN_TTL_DAYS,
} from '../../../src/lib/mcp/tokens';
import { SESSION_EXPIRED_LABEL } from '../../admin/error-labels';

const ERROR_LABELS: Record<string, string> = {
  no_session: SESSION_EXPIRED_LABEL,
  forbidden: '只有管理员可以申请管理级令牌',
  invalid_label: '请填写令牌名称（不超过 64 字）',
  invalid_ttl: `有效期需在 ${MIN_TOKEN_TTL_DAYS}–${MAX_TOKEN_TTL_DAYS} 天之间`,
  invalid_scope: '令牌级别不合法',
  not_found: '令牌不存在或已被吊销',
  unknown: '操作失败，请稍后重试',
};

export interface TokenRowView {
  id: number;
  label: string;
  scope: 'query' | 'manage';
  tokenPrefix: string;
  status: 'active' | 'revoked';
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export function TokenManager({
  tokens,
  canManage,
}: {
  tokens: TokenRowView[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [label, setLabel] = useState('');
  const [scope, setScope] = useState<'query' | 'manage'>(canManage ? 'manage' : 'query');
  const [ttlDays, setTtlDays] = useState(DEFAULT_TOKEN_TTL_DAYS);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<string | null>(null);
  const [copiedIssued, setCopiedIssued] = useState(false);
  const [isPending, startTransition] = useTransition();

  const onCreate = () => {
    setError(null);
    setIssued(null);
    if (!label.trim()) {
      setError(ERROR_LABELS.invalid_label ?? '请填写令牌名称');
      return;
    }
    startTransition(async () => {
      try {
        const result = await createMcpTokenAction({ label: label.trim(), scope, ttlDays });
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setIssued(result.token);      setLabel('');
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onRevoke = (id: number) => {
    if (!window.confirm('确认吊销该令牌？吊销后使用此令牌的客户端将立即收到 401。')) return;
    setError(null);
    startTransition(async () => {
      try {
        const result = await revokeMcpTokenAction(id);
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

  const onCopyIssued = async () => {
    if (!issued) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(issued);
      } else {
        const ta = document.createElement('textarea');
        ta.value = issued;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedIssued(true);
      window.setTimeout(() => setCopiedIssued(false), 1800);
    } catch {
      setCopiedIssued(false);
    }
  };

  return (
    <div className="mcp-token-panel">
      <section className="settings-card" aria-labelledby="mcp-token-create">
        <div className="settings-card-head">
          <div>
            <h3 id="mcp-token-create">生成新令牌</h3>
            <p className="muted">
              令牌明文<strong>只显示这一次</strong>，之后无法找回（服务端只存摘要）。
              把它填进 AI 客户端的 <code>Authorization: Bearer &lt;令牌&gt;</code>。
            </p>
          </div>
        </div>

        <div className="settings-grid-3">
          <label className="admin-filter-field">
            <span>名称（便于辨认）</span>
            <input
              type="text"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="例如：Claude Code"
              maxLength={64}
              autoComplete="off"
            />
          </label>
          <label className="admin-filter-field">
            <span>级别</span>
            <select
              value={scope}
              onChange={(event) => setScope(event.target.value as 'query' | 'manage')}
            >
              <option value="query">查询级（只读）</option>
              {canManage && <option value="manage">管理级（含服务器管理动作）</option>}
            </select>
          </label>
          <label className="admin-filter-field">
            <span>有效期（天）</span>
            <input
              type="number"
              value={ttlDays}
              min={MIN_TOKEN_TTL_DAYS}
              max={MAX_TOKEN_TTL_DAYS}
              onChange={(event) => setTtlDays(Number(event.target.value))}
            />
          </label>
        </div>

        <div className="settings-actions">
          <button type="button" className="btn" onClick={onCreate} disabled={isPending}>
            {isPending ? '生成中…' : '生成令牌'}
          </button>
        </div>

        {error && <p className="collect-error" role="alert">{error}</p>}

        {issued && (
          <div className="mcp-token-issued" role="status">
            <strong>令牌已生成 —— 请立刻复制，之后不再显示：</strong>
            <div className="mcp-token-issued-row">
              <code>{issued}</code>
              <button type="button" className="btn" onClick={onCopyIssued}>
                {copiedIssued ? '已复制' : '复制令牌'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="settings-card" aria-labelledby="mcp-token-list">
        <div className="settings-card-head">
          <div>
            <h3 id="mcp-token-list">我的令牌</h3>
            <p className="muted">吊销立即生效，客户端下次请求就会收到 401。</p>
          </div>
        </div>

        {tokens.length === 0 ? (
          <div className="empty">
            <strong className="empty-title">还没有令牌</strong>
            <span className="empty-text">生成一个查询级令牌，就能让 AI 客户端查开奖与预测。</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="draws">
              <thead>
                <tr>
                  <th>名称</th>
                  <th>级别</th>
                  <th>前缀</th>
                  <th>创建时间</th>
                  <th>到期时间</th>
                  <th>最近使用</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((token) => (
                  <tr key={token.id}>
                    <td><strong>{token.label}</strong></td>
                    <td>
                      <span className={`admin-badge ${token.scope === 'manage' ? 'error' : 'live'}`}>
                        {token.scope === 'manage' ? '管理级' : '查询级'}
                      </span>
                    </td>
                    <td><code>{token.tokenPrefix}…</code></td>
                    <td>{token.createdAt}</td>
                    <td>{token.expiresAt}</td>
                    <td>{token.lastUsedAt ?? '—'}</td>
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
                        <span className="muted">已吊销</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
