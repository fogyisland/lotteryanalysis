import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { getActiveSession } from '../../../src/lib/auth/session';
import { pool } from '../../../src/lib/db/client';
import { getSiteName } from '../../../src/lib/settings';
import { AdminSidebar } from '../AdminSidebar';

export const metadata = {
  title: '后台管理 · 中国彩票历史数据',
  description: '采集与数据运营控制台：任务、数据、用户、通知与备份。',
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getActiveSession();
  // proxy 已拦截；这里再做一次 defense in depth（含角色与强制下线校验）
  if (!session) redirect('/admin/login');
  if (session.role !== 'admin') redirect('/app?notice=admin_only');

  const siteName = await getSiteName(pool);

  return (
    <div className="admin-shell">
      <a className="skip-link" href="#main-content">跳到主内容</a>
      <AdminSidebar email={session.email} role={session.role} siteName={siteName} />
      <div className="admin-workspace">
        <main id="main-content" className="admin-main">{children}</main>
      </div>
    </div>
  );
}
