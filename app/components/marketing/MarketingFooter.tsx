import Link from 'next/link';
import { SITE } from '../../../src/lib/marketing/meta';
import Container from './Container';
import styles from './MarketingFooter.module.css';

export default function MarketingFooter() {
  return (
    <footer className={styles.footer}>
      <Container>
        <div className={styles.grid}>
          <div>
            <h4 className={styles.heading}>产品</h4>
            <ul className={styles.list}>
              <li><Link href="/">首页</Link></li>
              <li><Link href="/game">彩种</Link></li>
              <li><Link href="/docs">文档</Link></li>
              <li><Link href="/status">状态</Link></li>
              <li><Link href="/roadmap">路线图</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>资源</h4>
            <ul className={styles.list}>
              <li><a href={SITE.github} target="_blank" rel="noopener noreferrer">GitHub</a></li>
              <li><Link href="/changelog">更新日志</Link></li>
              <li><Link href="/blog">博客</Link></li>
              <li><Link href="/community">社区</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>公司</h4>
            <ul className={styles.list}>
              <li><Link href="/about">关于</Link></li>
              <li><Link href="/contact">联系</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>法务</h4>
            <ul className={styles.list}>
              <li><Link href="/terms">服务条款</Link></li>
              <li><Link href="/privacy">隐私政策</Link></li>
            </ul>
          </div>
        </div>
        <div className={styles.bottom}>
          <span>© 2026 {SITE.name} · Apache 2.0 · 开源透明</span>
        </div>
      </Container>
    </footer>
  );
}
