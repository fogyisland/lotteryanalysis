import { redirect } from 'next/navigation';

/**
 * 阶段二改造：原 `/game/*` 数据页整体迁入登录后的个人区 `/app/games/*`。
 * 这里保留重定向以兼容旧链接、书签与外部引用；页面组件由 /app 侧复用。
 */
export default function LegacyGameRedirect() {
  redirect('/app/games');
}
