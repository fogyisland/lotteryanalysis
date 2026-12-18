import Link from 'next/link';
import { SITE } from '../../../src/lib/marketing/meta';
import { getSession } from '../../../src/lib/auth/session';
import Container from './Container';
import ThemeToggle from '../ThemeToggle';
import styles from './MarketingNav.module.css';

export default async function MarketingNav() {
  let isAdmin = false;
  let isSignedIn = false;
  try {
    const session = await getSession();
    isSignedIn = Boolean(session);
    isAdmin = session?.role === 'admin';
  } catch {
    // SESSION_SECRET 未配置或构建期无请求上下文时按未登录处理
  }

  return (
    <header className={styles.nav}>
      <Container>
        <div className={styles.inner}>
          <Link href="/" className={styles.logo}>
            <span className={styles.logoMark} aria-hidden="true">
              <span>4</span><span>9</span><span>2</span>
              <span>3</span><span>5</span><span>7</span>
              <span>8</span><span>1</span><span>6</span>
            </span>
            <span className={styles.logoText}>{SITE.name}</span>
          </Link>
          <nav className={styles.links} aria-label="主导航">
            <Link href="/app" className={styles.link}>数据中心</Link>
            {isAdmin && (
              <Link href="/admin" className={styles.link}>管理后台</Link>
            )}
            <Link href="/#api" className={`${styles.link} ${styles.desktopOnly}`}>API 示例</Link>
            <Link href="/help" className={styles.link}>帮助</Link>
            <Link href="/about" className={styles.link}>关于</Link>
          </nav>
          <div className={styles.auth}>
            <ThemeToggle />
            {isAdmin ? (
              <Link href="/admin" className={styles.cta}>进入管理后台</Link>
            ) : (
              <Link href="/app" className={styles.cta}>
                {isSignedIn ? '进入个人空间' : '登录 / 进入'}
              </Link>
            )}
          </div>
        </div>
      </Container>
    </header>
  );
}
