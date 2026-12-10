import { redirect } from 'next/navigation';
import { pool } from '../../../src/lib/db/client';
import { countUsers } from '../../../src/lib/auth/users';
import { getSession } from '../../../src/lib/auth/session';
import { getSiteName } from '../../../src/lib/settings';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

const LUOSHU_GRID = [4, 9, 2, 3, 5, 7, 8, 1, 6];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  // 已登录 → 直接进个人空间
  const session = await getSession();
  if (session) redirect('/app');
  const { mode } = await searchParams;
  const initialMode = mode === 'register' ? 'register' : 'signin';
  const needsSetup = (await countUsers(pool)) === 0;
  const siteName = await getSiteName(pool);

  return (
    <main className="login-shell">
      {/* 阶段一品牌展示：PC 端左栏，移动端隐藏 */}
      <aside className="login-aside" aria-hidden="true">
        <div className="login-aside-top">
          <div className="login-aside-brand">
            <span className="login-aside-mark">洛</span>
            <span>{siteName}</span>
          </div>
          <span className="login-aside-tag">开源彩票数据 · 数理预测平台</span>
        </div>

        <div className="login-aside-center">
          <h2 className="login-aside-title">
            九宫数理<br />
            <em>洛书之美</em>
          </h2>
          <p className="login-aside-desc">
            用清晰的数据看见开奖历史，用可解释的模型探索号码规律。
            不承诺结果，只提供透明、可验证的分析工具。
          </p>
          <div className="login-aside-grid">
            {LUOSHU_GRID.map((n, i) => (
              <span key={n} className={i === 4 ? 'center' : ''}>{n}</span>
            ))}
          </div>
          <p className="login-aside-grid-note">纵横相加，皆为十五</p>
        </div>

        <div className="login-aside-bottom">
          <div><strong>08</strong><span>个彩种</span></div>
          <div><strong>03</strong><span>类统计模型</span></div>
          <div><strong>Apache 2.0</strong><span>开源协议</span></div>
        </div>
      </aside>

      {/* 表单区 */}
      <section className="login-panel">
        <div className="login-panel-inner">
          <a href="/" className="login-mobile-brand">
            <span aria-hidden="true">洛</span> {siteName}
          </a>
          <LoginForm initialMode={initialMode} />
          {needsSetup && (
            <p className="setup-hint">
              首次部署？<a href="/setup">使用初始化向导创建管理员</a>
            </p>
          )}
          <a href="/" className="login-back">返回首页</a>
        </div>
      </section>
    </main>
  );
}
