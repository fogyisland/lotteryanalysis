'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import ThemeToggle from '../components/ThemeToggle';
import { AdminIcon, type AdminIconName } from './AdminIcons';

interface AdminSidebarProps {
  email: string;
  role: 'admin' | 'member';
  /** 网站名称（来自 settings.site，初始化向导第 ③ 页可改）。 */
  siteName: string;
}

interface NavLink {
  href: string;
  label: string;
  icon: AdminIconName;
  /** 额外的高亮前缀（例如日志页算在任务中心下） */
  matchPrefixes?: string[];
}

interface NavSection {
  label: string;
  links: NavLink[];
}

const SECTIONS: NavSection[] = [
  {
    label: '运营',
    links: [
      { href: '/admin/overview', label: '总览', icon: 'overview' },
      { href: '/admin', label: '采集控制', icon: 'collect' },
      { href: '/admin/jobs', label: '任务中心', icon: 'jobs', matchPrefixes: ['/admin/logs'] },
      { href: '/admin/data', label: '数据管理', icon: 'data' },
    ],
  },
  {
    label: '系统',
    links: [
      { href: '/admin/users', label: '用户管理', icon: 'users' },
      { href: '/admin/mcp', label: 'MCP 令牌', icon: 'mcp' },
      { href: '/admin/audit', label: '审计日志', icon: 'audit' },
      { href: '/admin/backup', label: '备份与迁移', icon: 'backup' },
      { href: '/admin/train', label: '模型训练', icon: 'train' },
      { href: '/admin/settings', label: '通知与调度', icon: 'settings' },
      { href: '/admin/system', label: '系统状态', icon: 'system' },
    ],
  },
];

function isActive(pathname: string, link: NavLink): boolean {
  if (pathname === link.href) return true;
  if (link.href === '/admin') {
    // /admin 只匹配根路径，避免 /admin/jobs 抢走「采集控制」的高亮
    return false;
  }
  if (pathname.startsWith(`${link.href}/`)) return true;
  return (link.matchPrefixes ?? []).some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function AdminSidebar({ email, role, siteName }: AdminSidebarProps) {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(false);

  // 切换页面后收起移动端抽屉，避免遮挡内容
  useEffect(() => {
    setIsOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const accountInitial = email.trim().charAt(0).toUpperCase() || '管';

  return (
    <>
      <header className="admin-topbar">
        <Link href="/admin" className="admin-brand" aria-label="后台首页">
          <span className="admin-brand-mark" aria-hidden="true">洛</span>
          <span className="admin-brand-text">
            <strong>{siteName}</strong>
            <small>运营控制台</small>
          </span>
        </Link>
        <button
          type="button"
          className="admin-menu-toggle"
          onClick={() => setIsOpen((open) => !open)}
          aria-expanded={isOpen}
          aria-controls="admin-sidebar"
        >
          <span className="admin-menu-glyph" aria-hidden="true">
            <AdminIcon name={isOpen ? 'close' : 'menu'} />
          </span>
          {isOpen ? '收起' : '菜单'}
        </button>
      </header>

      <aside
        id="admin-sidebar"
        className={`admin-sidebar${isOpen ? ' is-open' : ''}`}
        aria-label="后台导航"
      >
        <Link href="/admin" className="admin-sidebar-brand">
          <span className="admin-brand-mark" aria-hidden="true">洛</span>
          <span className="admin-brand-text">
            <strong>{siteName}</strong>
            <small>运营控制台</small>
          </span>
        </Link>

        <nav className="admin-side-nav">
          {SECTIONS.map((section) => (
            <div key={section.label} className="admin-nav-section">
              <p className="admin-nav-label">{section.label}</p>
              {section.links.map((link) => {
                const active = isActive(pathname, link);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`admin-nav-item${active ? ' active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                  >
                    <AdminIcon name={link.icon} />
                    <span>{link.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-footer">
          <ThemeToggle />
          <Link href="/app" className="admin-back-link">
            <span aria-hidden="true">←</span> 返回个人空间
          </Link>
          <div className="admin-account">
            <span className="admin-avatar" aria-hidden="true">{accountInitial}</span>
            <span className="admin-account-text">
              <strong title={email}>{email || '未登录'}</strong>
              <small>{role === 'admin' ? '管理员' : '普通成员'}</small>
            </span>
          </div>
          <form action="/admin/logout" method="post" className="admin-logout-form">
            <button type="submit" className="btn admin-logout-btn">退出登录</button>
          </form>
        </div>
      </aside>

      <div
        className={`admin-sidebar-scrim${isOpen ? ' show' : ''}`}
        aria-hidden="true"
        onClick={() => setIsOpen(false)}
      />
    </>
  );
}
