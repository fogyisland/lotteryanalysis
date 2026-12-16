'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { GAMES } from '../../../lib/games';

/**
 * 彩种各模块之间的同级导航（开奖记录 / 号码分析 / 销量走势 / 模型实验 / 选号工具），
 * 外加一个**彩种切换器**。
 *
 * 为什么需要彩种切换器：
 *   这个导航原本只切「同一彩种的不同模块」，**切不了彩种** ——
 *   站在「双色球 · 模型实验」想预测大乐透，只能退回数据中心重新选一次彩种，
 *   绕一大圈。切换器换彩种时**停留在同一个模块**（模型实验 → 模型实验），
 *   于是「换彩种接着预测」是一步的事。
 *
 * 为什么是「客户端组件」：高亮当前模块需要 `usePathname`，切换彩种需要 `useRouter`。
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
  const router = useRouter();
  const base = `/app/games/${code}`;
  // 当前模块的后缀：'' = 开奖记录（hub），'/predict' = 模型实验……
  // 换彩种时按同一个后缀走，模块不丢。
  const modulePath = pathname.startsWith(base) ? pathname.slice(base.length) : '';

  const switchGame = (nextCode: string): void => {
    if (!nextCode || nextCode === code) return;
    router.push(`/app/games/${nextCode}${modulePath}`);
  };

  return (
    <nav className="game-subnav" aria-label={`${name}模块导航`}>
      <div className="game-subnav-inner">
        {/* 彩种切换器：放在可横向滚动的标签行**外面**，滚动模块标签时它不会跟着滚走 */}
        <div className="game-subnav-switch">
          <label htmlFor="game-subnav-switch">彩种</label>
          <select
            id="game-subnav-switch"
            value={code}
            onChange={(event) => switchGame(event.target.value)}
          >
            {GAMES.map((game) => (
              <option key={game.code} value={game.code}>{game.name}</option>
            ))}
          </select>
        </div>

        <div className="game-subnav-tabs">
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
      </div>
    </nav>
  );
}
