'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import ThemeToggle from '../components/ThemeToggle';

interface PersonalNavProps {
  email: string;
  isAdmin: boolean;
  /** 网站名称（来自 settings.site，初始化向导第 ③ 页可改）。 */
  siteName: string;
}

const LINKS = [
  { href: '/app', label: '概览' },
  { href: '/app/games', label: '数据中心' },
  { href: '/app/predictions', label: '预测历史' },
  { href: '/app/mcp', label: 'MCP 令牌' },
  { href: '/help', label: '帮助' },
  { href: '/about', label: '关于' },
];

export function PersonalNav({ email, isAdmin, siteName }: PersonalNavProps) {
  const pathname = usePathname();

  return (
    <header className="stage-nav">
      <div className="stage-nav-inner">
        <Link href="/app" className="stage-brand">
          <span className="stage-brand-mark" aria-hidden="true">洛</span>
          <span className="stage-brand-name">{siteName} <small>个人空间</small></span>
        </Link>
        <nav className="stage-links" aria-label="个人区导航">
          {LINKS.map((link) => {
            const active = link.href === '/app'
              ? pathname === '/app'
              : pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={active ? 'active' : ''}
                aria-current={active ? 'page' : undefined}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
        <div className="stage-actions">
          <ThemeToggle />
          {isAdmin && (
            <Link href="/admin" className="stage-admin-link">管理后台</Link>
          )}
          <span className="stage-user" title={email}>{email}</span>
          <form action="/admin/logout" method="post">
            <button type="submit" className="btn">退出</button>
          </form>
        </div>
      </div>
    </header>
  );
}
