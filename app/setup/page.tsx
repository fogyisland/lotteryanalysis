import { redirect } from 'next/navigation';
import { pool } from '../../src/lib/db/client';
import { countUsers } from '../../src/lib/auth/users';
import { SetupWizard } from './SetupWizard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: '系统初始化',
  description: '创建管理员账号并完成基础配置。',
};

export default async function SetupPage() {
  // 已经有用户则不再允许初始化
  if (await countUsers(pool) > 0) redirect('/admin/login');

  return (
    <main className="setup-shell">
      <div className="setup-card">
        <div className="setup-brand">
          <span aria-hidden="true">洛</span>
          <div>
            <strong>洛书数洛</strong>
            <small>首次部署初始化</small>
          </div>
        </div>
        <SetupWizard />
        <p className="setup-footnote">初始化完成后，你可以随时在管理后台修改这些设置。</p>
      </div>
    </main>
  );
}
