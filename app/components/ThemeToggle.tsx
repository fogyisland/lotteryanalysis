'use client';

import { useLayoutEffect, useState } from 'react';

/**
 * 主题选择器 — 4 个色块，设置 <html data-theme> 并持久化到 localStorage。
 *
 * app/layout.tsx 的预水合脚本已在 React 挂载前把 data-theme 写回 <html>，
 * 所以这里的初始态应当与 <html> 上已有的值一致。
 *
 * 为什么用 useLayoutEffect 而不是 useEffect：开发模式下 React StrictMode 会
 * 卸载并重新挂载组件，React 在重挂载时会清掉 <html> 上的 data-theme 属性，
 * 导致主题短暂闪回默认值。useLayoutEffect 在浏览器绘制前同步重写一次即可消除
 * 这个闪烁；生产环境该重写是一次无副作用的幂等赋值。
 */
const THEMES = ['dark', 'light', 'ocean', 'forest'] as const;
type Theme = typeof THEMES[number];

const STORAGE_KEY = 'theme';

function isTheme(v: string | null | undefined): v is Theme {
  return v === 'dark' || v === 'light' || v === 'ocean' || v === 'forest';
}

export default function ThemeToggle() {
  // SSR 无 DOM，必须给一个合法初值，否则服务端与客户端渲染出的 class 不一致。
  const [theme, setTheme] = useState<Theme>('dark');

  useLayoutEffect(() => {
    const current = document.documentElement.dataset.theme;
    if (isTheme(current)) setTheme(current);

    // 重挂载后把 data-theme 重写回去（生产环境等价于一次无害的幂等写入）。
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isTheme(stored)) document.documentElement.setAttribute('data-theme', stored);
  }, []);

  function apply(next: Theme) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 隐私模式 / 配额错误不致命：本次页面生命周期内主题仍然生效，
      // 只是下次访问会回退到默认 dark，这里明确吞掉并保持 UI 一致。
    }
  }

  return (
    <label className="theme-picker">
      <span className="sr-only">选择界面主题</span>
      <select value={theme} onChange={(event) => apply(event.target.value as Theme)} aria-label="界面主题">
        <option value="dark">玄黑</option>
        <option value="light">浅色</option>
        <option value="ocean">海蓝</option>
        <option value="forest">松林</option>
      </select>
    </label>
  );
}
