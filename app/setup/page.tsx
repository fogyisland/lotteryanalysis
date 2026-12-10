import { redirect } from 'next/navigation';
import { pool } from '../../src/lib/db/client';
import { countUsers } from '../../src/lib/auth/users';
import { getSiteConfig } from '../../src/lib/settings';
import { DEFAULTS } from '../../src/lib/settings';
import { SetupWizard } from './SetupWizard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: '系统初始化',
  description: '配置数据库连接、创建管理员、设置网站名称并完成初始化。',
};

export default async function SetupPage() {
  // 数据库还没配好时（第一次部署），连 countUsers 都跑不了 —— 此时不能重定向，
  // 得让人留在向导第 ① 页填连接信息。
  let initialized = false;
  try {
    initialized = (await countUsers(pool)) > 0;
  } catch (error) {
    console.error('[setup] 检查初始化状态失败（数据库可能还没配置）：', error);
  }
  // 已经有用户则不再允许初始化
  if (initialized) redirect('/admin/login');

  const site = await getSiteConfig(pool);

  return (
    <main className="setup-shell">
      <div className="setup-card">
        <div className="setup-brand">
          <span aria-hidden="true">洛</span>
          <div>
            <strong>{site.name || DEFAULTS.site.name}</strong>
            <small>首次部署初始化</small>
          </div>
        </div>
        <SetupWizard
          defaultSiteName={site.name || DEFAULTS.site.name}
          defaultTagline={site.tagline || DEFAULTS.site.tagline}
        />
        <p className="setup-footnote">初始化完成后，你可以随时在管理后台修改这些设置。</p>
      </div>
    </main>
  );
}
