import { redirect } from 'next/navigation';

/**
 * `/game/*` 旧路由 → `/app/games/*` 新路由。
 *
 * 为什么用 catch-all 而不是「每层一个 page.tsx + layout 里 redirect」：
 *   · 早先是 `app/game/layout.tsx` 里一句 `redirect('/app/games')`，
 *     它把**所有**子路径都压成同一个目标 —— `/game/ssq/predict` 会丢掉
 *     彩种与模块，用户落地在数据中心首页；
 *   · 而且 layout 一拦，`app/game/[code]`、`numbers`、`predict` 的 page.tsx
 *     永远渲染不到（死代码还留在构建产物里）。
 * 现在一个 catch-all 页面按层级映射到对应新地址，旧书签/外链都能原样落到
 * 正确页面。层级不认识就退回数据中心，绝不 404。
 */
const MODULES = new Set(['numbers', 'trend', 'predict', 'cover']);

export const dynamic = 'force-dynamic';

export default async function LegacyGameRedirect({
  params,
}: {
  params: Promise<{ slug?: string[] }>;
}) {
  const { slug } = await params;
  const segments = slug ?? [];

  // /game
  if (segments.length === 0) redirect('/app/games');

  const [code, mod, ...rest] = segments;
  // 未知的深层路径：退到数据中心，而不是拼出一个必然 404 的地址
  if (!code || rest.length > 0) redirect('/app/games');

  const safeCode = encodeURIComponent(code);
  if (mod === undefined) redirect(`/app/games/${safeCode}`);
  if (MODULES.has(mod)) redirect(`/app/games/${safeCode}/${mod}`);
  redirect('/app/games');
}
