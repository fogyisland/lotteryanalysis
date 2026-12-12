import { redirect } from 'next/navigation';
import { pool } from '../../src/lib/db/client';
import { getSiteConfig } from '../../src/lib/settings';
import { DEFAULTS } from '../../src/lib/settings';
import { describeDbConfig, isDbConfigured } from '../../src/lib/db/config';
import { envFilePath, isSetupCompletedInEnvFile } from '../../src/lib/db/setup-config';
import { SetupWizard } from './SetupWizard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: '系统初始化',
  description: '配置数据库连接、创建管理员、设置网站名称并完成初始化。',
};

export default async function SetupPage() {
  // 数据库还没配好时（第一次部署），连查库都跑不了 —— 此时不能重定向，
  // 得让人留在向导第 ① 页填连接信息。
  //
  // 「还没配」与「配了但连不上」是两回事，前者根本不用查：
  // 没有连接参数时每次查询都必然抛「Access denied for user ''@'localhost'」，
  // 那条噪音会让部署的人以为服务坏了 —— 而事实只是「还没初始化」。
  const configured = isDbConfigured();
  // 判据是「向导有没有走完」（.env 里的 SETUP_COMPLETED 标记），
  // **不是**「有没有用户」—— 第 ② 页自己就要建管理员，用「有用户」当判据
  // 会把人踢去登录页，第 ③、④ 页永远走不到（实测：点完「创建管理员」就跳走）。
  //
  // 读文件而不是查库：数据库连不上时这个页面照样能打开。
  const completed = isSetupCompletedInEnvFile();
  // 已经完整初始化过 → 不再允许重新初始化
  if (completed) redirect('/admin/login');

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
