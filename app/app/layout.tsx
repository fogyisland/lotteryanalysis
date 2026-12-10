import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { getActiveSession } from '@/src/lib/auth/session';
import { pool } from '@/src/lib/db/client';
import { getSiteName } from '@/src/lib/settings';
import { PersonalNav } from './PersonalNav';

export const metadata = {
  title: '个人空间',
  description: '登录后查看开奖数据、号码分析与模型实验。',
};

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getActiveSession();
  // proxy 已在边缘拦截未登录；这里再做一次 defense in depth（含强制下线校验）
  if (!session) redirect('/admin/login');

  const siteName = await getSiteName(pool);

  return (
    <div className="stage-shell">
      <PersonalNav email={session.email} isAdmin={session.role === 'admin'} siteName={siteName} />
      <main id="main-content" className="app-shell app-main">{children}</main>
      <footer className="stage-footer">
        <div className="app-shell">
          <span>{siteName} · 个人空间</span>
          <span>统计数据仅供娱乐与学习，请理性参与彩票</span>
        </div>
      </footer>
    </div>
  );
}
