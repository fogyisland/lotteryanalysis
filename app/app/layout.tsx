import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { getActiveSessionCached } from '@/app/lib/session';
import { getSiteNameCached } from '@/app/lib/site';
import { PersonalNav } from './PersonalNav';

export const metadata = {
  title: '个人空间',
  description: '登录后查看开奖数据、号码分析与模型实验。',
};

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getActiveSessionCached();
  // proxy 已在边缘拦截未登录；这里再做一次 defense in depth（含强制下线校验）
  if (!session) redirect('/admin/login');

  const siteName = await getSiteNameCached();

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
