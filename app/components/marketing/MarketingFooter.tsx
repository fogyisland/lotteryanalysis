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
              <li><Link href="/app">个人空间</Link></li>
              <li><Link href="/#api">MCP 接入</Link></li>
              <li><Link href="/admin/login">管理后台</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>支持</h4>
            <ul className={styles.list}>
              <li><Link href="/help">使用帮助</Link></li>
              <li><Link href="/about">关于本项目</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>资源</h4>
            <ul className={styles.list}>
              <li><a href={SITE.github} target="_blank" rel="noopener noreferrer">GitHub</a></li>
              <li><a href={`${SITE.github}/blob/main/docs/mcp.md`} target="_blank" rel="noopener noreferrer">接入说明 ↗</a></li>
              <li><a href={`${SITE.github}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">开源许可（Apache 2.0）↗</a></li>
              <li><a href={SITE.github} target="_blank" rel="noopener noreferrer">问题反馈与源码 ↗</a></li>
            </ul>
          </div>
        </div>
        <div className={styles.bottom}>
          <span>© 2026 徐鹏 · {SITE.name} · Apache 2.0 · 开源透明</span>
        </div>
      </Container>
    </footer>
  );
}
