import { pool } from '../../../../src/lib/db/client';
import { listAllTokens, type DbDate } from '../../../../src/lib/mcp/tokens';
import { AdminTokenTable } from './AdminTokenTable';

export const dynamic = 'force-dynamic';

function formatDateTime(value: DbDate | null): string {
  if (value === null) return '—';
  const date = value instanceof Date ? value : new Date(value.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default async function AdminMcpPage() {
  const tokens = await listAllTokens(pool, 500);
  const active = tokens.filter((token) => token.status === 'active');
  const manageCount = active.filter((token) => token.scope === 'manage').length;

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">MCP 令牌</h1>
          <p className="page-lede">
            平台上的 MCP 访问令牌一览。令牌按人发放：普通用户只能拿到查询级，
            管理员可自助申请管理级。怀疑泄露时，在这里直接吊销 —— 客户端下次请求即失效。
          </p>
        </div>
      </header>

      <div className="metric-grid admin-metrics" aria-label="令牌概况">
        <div className="metric-card">
          <span className="metric-label">令牌总数</span>
          <strong className="metric-value">{tokens.length}</strong>
          <span className="metric-note">含已吊销</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">生效中</span>
          <strong className="metric-value">{active.length}</strong>
          <span className="metric-note">未过期未吊销</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">管理级</span>
          <strong className="metric-value">{manageCount}</strong>
          <span className="metric-note">含服务器管理动作</span>
        </div>
      </div>

      <div className="section-heading">
        <div>
          <h2>令牌列表</h2>
          <p>只显示前缀 —— 服务端不保存令牌明文，管理员也看不到别人的令牌</p>
        </div>
      </div>

      <AdminTokenTable
        tokens={tokens.map((token) => ({
          id: token.id,
          email: token.email,
          role: token.role,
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
        吊销会记入审计日志。令牌到期后自动失效；持有人被降级为普通成员时，
        他的管理级令牌立即失去管理权限。
      </p>
    </section>
  );
}
