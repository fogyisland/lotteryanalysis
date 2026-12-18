import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getActiveSessionCached } from '@/app/lib/session';
import { pool } from '@/src/lib/db/client';
import { listUserTokens, maxScopeForRole, type DbDate } from '@/src/lib/mcp/tokens';
import { TokenManager } from './TokenManager';

export const dynamic = 'force-dynamic';

function formatDateTime(value: DbDate | null): string {
  if (value === null) return '—';
  const date = value instanceof Date ? value : new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default async function McpTokensPage() {
  const session = await getActiveSessionCached();
  if (!session) redirect('/admin/login');

  const tokens = await listUserTokens(pool, session.userId);
  const canManage = maxScopeForRole(session.role) === 'manage';

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span><span>MCP 令牌</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">个人空间 / MCP 令牌</span>
          <h1 className="page-title">MCP 令牌</h1>
          <p className="page-lede">
            令牌让 AI 客户端（Claude Code / OpenCode / Cursor…）通过
            <code> POST /api/mcp </code>访问本平台的数据与工具。
            {canManage
              ? '你的账号是管理员，可以申请管理级令牌 —— 除查询外，还能触发采集、查看任务与推送企业微信。'
              : '你的令牌是查询级：只能查数据（开奖、频次、预测），不能触发采集或推送通知。'}
          </p>
        </div>
      </header>

      <TokenManager
        canManage={canManage}
        tokens={tokens.map((token) => ({
          id: token.id,
          label: token.label,
          scope: token.scope,
          tokenPrefix: token.token_prefix,
          status: token.status,
          createdAt: formatDateTime(token.created_at),
          expiresAt: formatDateTime(token.expires_at),
          lastUsedAt: formatDateTime(token.last_used_at),
        }))}
      />

      <p className="admin-hint-note">
        <span aria-hidden="true">ⓘ</span>
        令牌明文只在生成时显示一次，服务端只保存它的摘要；泄露了就在这里吊销。
        到期后自动失效，也可以在到期前手动吊销。
      </p>
    </>
  );
}
