'use client';

import { useEffect, useState } from 'react';

/**
 * 用户是否开启了「减少动态效果」（系统 / 浏览器设置）。
 *
 * recharts 的动画是 JS 驱动的，不受 CSS 的 `prefers-reduced-motion` 媒体查询影响；
 * 图表组件用这个 hook 决定 `isAnimationActive`。
 *
 * 初始值固定为 false（SSR 无水合差异），挂载后再同步真实值。
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  return reduced;
}
