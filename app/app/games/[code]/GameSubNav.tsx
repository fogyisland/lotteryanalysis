'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * 彩种各模块之间的同级导航（开奖记录 / 号码分析 / 销量走势 / 模型实验 / 选号工具）。
 *
 * 为什么需要：`/app/games/[code]` 是入口 hub，往下 4 个模块过去只能从 hub 进；
 * 站在 `/numbers` 想去 `/trend`，要先退回 hub 再点进去 —— 移动端尤其绕。
 *
 * 为什么是「客户端组件」：高亮当前模块需要 `usePathname`。
 * 为什么不用 hover 效果去猜：`aria-current="page"` 是给读屏用的，必须真的正确。
 */
const MODULES = [
  { segment: '', label: '开奖记录' },
  { segment: 'numbers', label: '号码分析' },
  { segment: 'trend', label: '销量走势' },
  { segment: 'predict', label: '模型实验' },
  { segment: 'cover', label: '选号工具' },
] as const;

interface GameSubNavProps {
  code: string;
  name: string;
}

export default function GameSubNav({ code, name }: GameSubNavProps) {
  const pathname = usePathname();
  const base = `/app/games/${code}`;

  return (
    <nav className="game-subnav" aria-label={`${name}模块导航`}>
      <div className="game-subnav-inner">
        {MODULES.map((mod) => {
          const href = mod.segment ? `${base}/${mod.segment}` : base;
          // 一级模块（''）只在精确匹配时高亮，否则它会在所有子页都亮着。
          const active = mod.segment === ''
            ? pathname === base || pathname === `${base}/`
            : pathname.startsWith(href);
          return (
            <Link
              key={mod.segment || 'root'}
              href={href}
              className={active ? 'game-subnav-link active' : 'game-subnav-link'}
              aria-current={active ? 'page' : undefined}
            >
              {mod.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
