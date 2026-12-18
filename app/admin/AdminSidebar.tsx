'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import ThemeToggle from '../components/ThemeToggle';
import { AdminIcon, type AdminIconName } from './AdminIcons';

/** 900px 是后台抽屉的断点（见 app/globals.css 的 @media (max-width: 900px)）。 */
function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 900px)');
    const sync = () => setIsMobile(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return isMobile;
}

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
      { href: '/admin/train-settings', label: '训练设置', icon: 'settings' },
      { href: '/admin/validate', label: '模型验证', icon: 'validate' },
      { href: '/admin/model-transfer', label: '模型迁移', icon: 'backup' },
      { href: '/admin/settings', label: '通知与调度', icon: 'settings' },
      { href: '/admin/database', label: '数据库管理', icon: 'data' },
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
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const isMobile = useIsMobile();

  // 切换页面后收起移动端抽屉，避免遮挡内容
  useEffect(() => {
    setIsOpen(false);
  }, [pathname]);

  // 打开时把焦点送进抽屉：手机上抽屉是覆盖层，不移动焦点的话键盘 / 读屏
  // 用户仍停在「菜单」按钮上，看不出抽屉已经展开。
  useEffect(() => {
    if (!isMobile || !isOpen) return;
    panelRef.current?.focus();
  }, [isMobile, isOpen]);

  // 抽屉是移动端的模态覆盖层：展开期间把主内容设成 inert，Tab 与读屏就不会
  // 落到遮罩下面的页面里（否则「焦点在抽屉、Tab 却跳进后面的表格」）。
  // 顶栏不在 main 内，所以「收起」按钮始终可用。
  useEffect(() => {
    if (!isMobile) return;
    const main = document.getElementById('main-content');
    if (!main) return;
    if (isOpen) main.setAttribute('inert', '');
    else main.removeAttribute('inert');
    return () => main.removeAttribute('inert');
  }, [isMobile, isOpen]);

  const closeDrawer = useCallback((restoreFocus: boolean) => {
    setIsOpen(false);
    if (restoreFocus) toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDrawer(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, closeDrawer]);

  const accountInitial = email.trim().charAt(0).toUpperCase() || '管';
  // 展开时按模态对话框处理；桌面端侧栏是常驻的，不能报成 dialog。
  const isModal = isMobile && isOpen;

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
          ref={toggleRef}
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
        ref={panelRef}
        id="admin-sidebar"
        className={`admin-sidebar${isOpen ? ' is-open' : ''}`}
        aria-label="后台导航"
        role={isModal ? 'dialog' : undefined}
        aria-modal={isModal ? true : undefined}
        // 手机上收起时整块设为 inert：translateX 只是视觉移出屏幕，里面的
        // 链接仍会被 Tab 聚焦（「退出登录」也能摸到），读屏也会念一串
        // 看不见的导航项。桌面端侧栏常驻，不能 inert。
        inert={isMobile && !isOpen}
        tabIndex={-1}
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
        onClick={() => closeDrawer(true)}
      />
    </>
  );
}
