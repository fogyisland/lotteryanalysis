import { redirect } from 'next/navigation';
import { pool } from '../../src/lib/db/client';
import { countUsers } from '../../src/lib/auth/users';
import { getSiteConfig } from '../../src/lib/settings';
import { DEFAULTS } from '../../src/lib/settings';
import { describeDbConfig, isDbConfigured } from '../../src/lib/db/config';
import { envFilePath } from '../../src/lib/db/setup-config';
import { SetupWizard } from './SetupWizard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: '系统初始化',
  description: '配置数据库连接、创建管理员、设置网站名称并完成初始化。',
};

export default async function SetupPage() {
  // 数据库还没配好时（第一次部署），连 countUsers 都跑不了 —— 此时不能重定向，
  // 得让人留在向导第 ① 页填连接信息。
  //
  // 「还没配」与「配了但连不上」是两回事，前者根本不用查：
  // 没有连接参数时每次查询都必然抛「Access denied for user ''@'localhost'」，
  // 那条噪音会让部署的人以为服务坏了 —— 而事实只是「还没初始化」。
  const configured = isDbConfigured();
  let initialized = false;
  if (configured) {
    try {
      initialized = (await countUsers(pool)) > 0;
    } catch (error) {
      console.error('[setup] 检查初始化状态失败（数据库可能还没配置）：', error);
    }
  }
  // 已经有用户则不再允许初始化
  if (initialized) redirect('/admin/login');

  const site = await getSiteConfig(pool);

  // 当前生效的数据库配置：来源 + 各项值（预填进第 ① 页，省得用户重打一遍）。
  // 密码不取 —— 任何地方都不回显密码。
  const { source, config } = describeDbConfig();
  const dbDefaults = {
    host: config?.host ?? '127.0.0.1',
    port: config?.port ?? 3306,
    user: config?.user ?? '',
    database: config?.database ?? '',
    poolSize: config?.poolSize ?? 10,
  };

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
          dbSource={source}
          dbDefaults={dbDefaults}
          envPath={envFilePath()}
        />
        <p className="setup-footnote">初始化完成后，你可以随时在管理后台修改这些设置。</p>
      </div>
    </main>
  );
}
