import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getSession } from '../../../src/lib/auth/session';
import { getSiteNameCached } from '../../lib/site';
import { isSetupCompletedInEnvFile } from '../../../src/lib/db/setup-config';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

const LUOSHU_GRID = [4, 9, 2, 3, 5, 7, 8, 1, 6];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; next?: string }>;
}) {
  // 会话密钥缺失时 getSession() 会抛（sessionOptions 要求 ≥32 字节）。
  //
  // 不让它变成一个冷冰冰的 500：这里是部署完成后最可能先被访问的页面，
  // 给一句「系统还没配好密钥、去 /setup 第 ① 页」比 500 有用得多。
  // 只捕获密钥这一类错，其它异常照旧抛出（别把真问题藏起来）。
  let session = null;
  try {
    session = await getSession();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('SESSION_SECRET')) throw error;
    return (
      <main id="main-content" className="login-shell">
        <section className="login-panel">
          <div className="login-panel-inner">
            <h1 style={{ fontSize: 20, marginBottom: 12 }}>系统尚未完成配置</h1>
            <p style={{ lineHeight: 1.8, opacity: 0.85 }}>
              缺少 <code>SESSION_SECRET</code>（需 ≥ 32 字节），会话无法建立，
              所以登录页打不开。
            </p>
            <p style={{ lineHeight: 1.8, opacity: 0.85 }}>
              解决办法：访问 <Link href="/setup">/setup 初始化向导</Link> 的第 ① 页 ——
              它会自动生成一个密钥并写进配置文件；如果数据库也已配好，
              这一步能立刻完成，无需重启。
            </p>
            <p style={{ lineHeight: 1.8, opacity: 0.7, fontSize: 13 }}>
              也可以手动在配置文件里加一行
              <code>SESSION_SECRET=&lt;openssl rand -base64 48&gt;</code>
              ，然后重启服务。
            </p>
          </div>
        </section>
      </main>
    );
  }
  const { mode, next } = await searchParams;
  // 已登录 → 管理员默认进后台（或安全回跳到 next），普通成员进个人空间
  if (session) {
    const safeNext = typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')
      && next !== '/admin/login' && next !== '/admin/logout'
      ? next
      : null;
    if (session.role === 'admin') {
      redirect(safeNext ?? '/admin');
    }
    redirect(safeNext && !safeNext.startsWith('/admin') ? safeNext : '/app');
  }
  const initialMode = mode === 'register' ? 'register' : 'signin';
  // 「还没初始化」的判据是 .env 里的 SETUP_COMPLETED 标记（向导第 ④ 页写），
  // **不是**「users 表里有没有人」—— 向导第 ② 页刚建完管理员时初始化其实
  // 还没走完（网站名、历史数据都没导），用 countUsers 判会让这个提示提前消失。
  const needsSetup = !isSetupCompletedInEnvFile();
  const siteName = await getSiteNameCached();

  return (
    <main id="main-content" className="login-shell">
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
          <Link href="/" className="login-mobile-brand">
            <span aria-hidden="true">洛</span> {siteName}
          </Link>
          <LoginForm initialMode={initialMode} setupRequired={needsSetup} nextPath={next} />
          {needsSetup && (
            <p className="setup-hint">
              首次部署？<Link href="/setup">使用初始化向导创建管理员</Link>
            </p>
          )}
          <Link href="/" className="login-back">返回首页</Link>
        </div>
      </section>
    </main>
  );
}
