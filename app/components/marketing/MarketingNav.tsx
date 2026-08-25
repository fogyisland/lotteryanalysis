import Link from 'next/link';
import { SITE } from '../../../src/lib/marketing/meta';
import Container from './Container';
import styles from './MarketingNav.module.css';

const LINKS = [
  { href: '/', label: '首页' },
  { href: '/game', label: '彩种' },
  { href: '/docs', label: '文档' },
  { href: '/status', label: '状态' },
  { href: '/pricing', label: '定价' },
  { href: '/contact', label: '联系' },
];

export default function MarketingNav() {
  return (
    <header className={styles.nav}>
      <Container>
        <div className={styles.inner}>
          <Link href="/" className={styles.logo}>
            <span className={styles.logoMark}>洛</span>
            <span className={styles.logoText}>{SITE.name}</span>
          </Link>
          <nav className={styles.links}>
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} className={styles.link}>
                {l.label}
              </Link>
            ))}
          </nav>
          <div className={styles.auth}>
            {/* 5A stub: hardcoded 未登录态。5B 阶段替换为真 auth state */}
            <Link href="/admin/login" className={styles.link}>登录</Link>
            <Link href="/admin/login" className={styles.cta}>注册</Link>
          </div>
        </div>
      </Container>
    </header>
  );
}
