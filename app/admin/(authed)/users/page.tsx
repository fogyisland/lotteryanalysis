import { getSession } from '../../../../src/lib/auth/session';
import { pool } from '../../../../src/lib/db/client';
import { listUsers } from '../../../../src/lib/auth/users';
import { listLoginAttempts } from '../../../../src/lib/auth/login-attempts';
import { UsersTable } from '../../UsersTable';
import { CreateUserForm } from '../../CreateUserForm';

export const dynamic = 'force-dynamic';

const REASON_LABELS: Record<string, string> = {
  register: '注册并登录',
  bad_credentials: '邮箱或密码错误',
  email_taken: '邮箱已被注册',
  password_too_short: '密码过短',
  invalid_email: '邮箱格式错误',
  rate_limited: '尝试过于频繁',
  register_failed: '注册失败',
  signin_failed: '登录失败',
};

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default async function UsersPage() {
  const [session, users, attempts] = await Promise.all([
    getSession(),
    listUsers(pool),
    listLoginAttempts(pool, 20),
  ]);

  const adminCount = users.filter((user) => user.role === 'admin').length;
  const memberCount = users.length - adminCount;
  const latest = users.reduce<string | null>((acc, user) => {
    if (!acc) return user.created_at;
    return user.created_at > acc ? user.created_at : acc;
  }, null);

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">用户管理</h1>
          <p className="page-lede">
            管理账号角色、密码与会话。注册入口保持开放，首个注册用户自动成为管理员，
            后续注册均为普通成员；管理员也可直接新建账号。
          </p>
        </div>
      </header>

      <div className="metric-grid admin-metrics" aria-label="用户概况">
        <div className="metric-card">
          <span className="metric-label">用户总数</span>
          <strong className="metric-value">{users.length}</strong>
          <span className="metric-note">已注册账号</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">管理员</span>
          <strong className="metric-value">{adminCount}</strong>
          <span className="metric-note">可访问后台</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">普通成员</span>
          <strong className="metric-value">{memberCount}</strong>
          <span className="metric-note">仅个人空间</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">最近注册</span>
          <strong className="metric-value metric-value-sm">
            {latest ? new Date(latest).toLocaleDateString('zh-CN') : '—'}
          </strong>
          <span className="metric-note">按注册时间</span>
        </div>
      </div>

      <div className="section-heading">
        <div>
          <h2>账号列表</h2>
          <p>当前账号的角色与删除操作受保护，确保后台始终有管理员可用</p>
        </div>
      </div>

      {users.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有注册用户</strong>
          <span className="empty-text">打开登录页即可注册，首个账号会成为管理员。</span>
        </div>
      ) : (
        <UsersTable users={users} currentUserId={session?.userId ?? 0} />
      )}

      <p className="admin-hint-note">
        <span aria-hidden="true">ⓘ</span>
        角色调整立即生效；重置密码或强制下线会让该用户所有旧会话立即失效
        —— 重置密码还会一并吊销他的 MCP 令牌（强制下线只影响网页会话）。
      </p>

      <CreateUserForm />

      <div className="section-heading">
        <div>
          <h2>最近登录记录</h2>
          <p>包含成功登录与失败尝试，保留天数可在「通知与调度」中配置</p>
        </div>
      </div>
      {attempts.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有登录记录</strong>
          <span className="empty-text">用户登录或注册后会在此留下审计记录。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws admin-login-table table-cards">
            <thead>
              <tr>
                <th>时间</th>
                <th>邮箱</th>
                <th>来源 IP</th>
                <th>结果</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((attempt) => (
                <tr key={attempt.id}>
                  <td>{formatDateTime(attempt.created_at)}</td>
                  <td data-label="邮箱"><strong>{attempt.email}</strong></td>
                  <td data-label="来源 IP"><code>{attempt.ip}</code></td>
                  <td data-label="结果">
                    <span className={`admin-badge ${attempt.ok ? 'live' : 'error'}`}>
                      {attempt.ok ? '成功' : '失败'}
                    </span>
                  </td>
                  <td data-label="说明">{attempt.reason ? (REASON_LABELS[attempt.reason] ?? attempt.reason) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
