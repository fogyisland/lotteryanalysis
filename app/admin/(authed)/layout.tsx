import type { ReactNode } from 'react';
import { getSession } from '../../../src/lib/auth/session';

export const metadata = {
  title: '后台管理 · 中国彩票历史数据',
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <span className="admin-badge">后台管理</span>
        <h2 style={{ margin: 0 }}>采集与数据</h2>
        {session && (
          <span className="muted" style={{ marginLeft: 'auto', fontSize: 13 }}>
            {session.email}
          </span>
        )}
        <form action="/admin/logout" method="post">
          <button type="submit" className="btn" style={{ background: 'var(--muted)' }}>登出</button>
        </form>
      </div>
      <nav style={{ display: 'flex', gap: 12, marginBottom: 16, fontSize: 14 }}>
        <a href="/admin">采集控制</a>
        <a href="/admin/settings">设置</a>
      </nav>
      {children}
    </div>
  );
}
