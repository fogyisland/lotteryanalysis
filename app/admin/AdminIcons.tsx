import type { ReactNode } from 'react';

/**
 * 后台导航图标（统一的一套线性图标）。
 *
 * 为什么不用字符：早先后台 11 个入口混用了 4 种「Unicode 符号族」
 * （几何图形 ◈◎▦ + 排版符号 ✎⚙ + 箭头 ⇅ + 技术符号 ⌘）——
 * 字重、笔画粗细、视觉重心全不一样，并排看很杂。
 * 换成同一套 18px / 1.6px 描边、统一圆角的 SVG 后，深浅主题都靠 currentColor
 * 自动跟随，也不再受各平台字体替换（emoji / 符号缺字）影响。
 */
export type AdminIconName =
  | 'overview'
  | 'collect'
  | 'jobs'
  | 'data'
  | 'users'
  | 'mcp'
  | 'audit'
  | 'backup'
  | 'train'
  | 'validate'
  | 'settings'
  | 'system'
  | 'menu'
  | 'close';

const PATHS: Record<AdminIconName, ReactNode> = {
  // 总览：2×2 宫格
  overview: (
    <>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
    </>
  ),
  // 采集控制：实心播放三角
  collect: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.4 8.6 16 12 10.4 15.4Z" />
    </>
  ),
  // 任务中心：列表（行首圆点 + 文本行）
  jobs: (
    <>
      <circle cx="4.6" cy="7" r="1.1" />
      <circle cx="4.6" cy="12" r="1.1" />
      <circle cx="4.6" cy="17" r="1.1" />
      <path d="M8.5 7h11M8.5 12h11M8.5 17h11" />
    </>
  ),
  // 数据管理：数据库柱体
  data: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="2.8" />
      <path d="M5 6v12c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8V6" />
      <path d="M5 12c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8" />
    </>
  ),
  // 用户管理：两个人形
  users: (
    <>
      <circle cx="9.5" cy="8" r="3.2" />
      <path d="M3.8 19.2c0-3.1 2.55-5.6 5.7-5.6s5.7 2.5 5.7 5.6" />
      <circle cx="17.4" cy="9.4" r="2.3" />
      <path d="M14.9 19.2c0-2.6.9-4.4 3.1-4.4 1.3 0 2.2.6 2.7 1.6" />
    </>
  ),
  // MCP 令牌：钥匙
  mcp: (
    <>
      <circle cx="8.2" cy="8.2" r="3.3" />
      <path d="M10.6 10.6 18.4 18.4" />
      <path d="M15.6 15.6l1.7-1.7" />
    </>
  ),
  // 审计日志：带折角的文档
  audit: (
    <>
      <path d="M14 3H7.5A2 2 0 0 0 5.5 5v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7.5Z" />
      <path d="M14 3v4.5h4.5" />
      <path d="M9 12.5h6M9 16.5h4" />
    </>
  ),
  // 备份与迁移：上下交换箭头
  backup: (
    <>
      <path d="M5.5 8h9.5" />
      <path d="M12 4.8 15.2 8 12 11.2" />
      <path d="M18.5 16H9" />
      <path d="M12 12.8 8.8 16 12 19.2" />
    </>
  ),
  // 模型训练：芯片
  train: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="2" />
      <path d="M10 3.2v3.8M14 3.2v3.8M10 17v3.8M14 17v3.8" />
      <path d="M3.2 10h3.8M3.2 14h3.8M17 10h3.8M17 14h3.8" />
    </>
  ),
  // 模型验证：柱状图 + 对勾
  validate: (
    <>
      <path d="M4 19.2v-6.4M9 19.2V9.6M14 19.2v-4" />
      <path d="M9.5 4.8l2.2 2.2 4-4.4" />
      <path d="M3 21h18" />
    </>
  ),
  // 通知与调度：滑杆
  settings: (
    <>
      <path d="M3.5 8h9M16.5 8h4M3.5 16h4M11.5 16h9" />
      <circle cx="14.5" cy="8" r="2.2" />
      <circle cx="9.5" cy="16" r="2.2" />
    </>
  ),
  // 系统状态：心跳折线
  system: (
    <>
      <path d="M2.8 12h4L9.2 5.6l4 12.8 2.4-6.4h5" />
    </>
  ),
  menu: (
    <>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </>
  ),
  close: (
    <>
      <path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6" />
    </>
  ),
};

export function AdminIcon({ name }: { name: AdminIconName }) {
  return (
    <svg
      className="admin-icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
