'use client';

import { useLayoutEffect, useState, type KeyboardEvent } from 'react';

/**
 * 主题选择器 —— 4 个色点（当前主题带描边），点一下即切换，无下拉框、无确认。
 *
 * 为什么从 <select> 改成色点：下拉框得点开再看一遍选项，选完还要回读名字；
 * 四套主题本来就是「看颜色选」，直接给色点是更短的一步。留个小字名字给
 * 不确定的人看，手机上隐藏掉以免挤坏导航。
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

/** 与 globals.css 里各主题的 --bg 保持一致（用于同步 <meta name="theme-color">）。 */
const THEME_COLORS: Record<Theme, string> = {
  dark: '#0b1011',
  light: '#f2f4f1',
  ocean: '#08191d',
  forest: '#0b1711',
};

function syncThemeColor(theme: Theme): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[theme]);
}

const THEME_LABELS: Record<Theme, string> = {
  dark: '玄黑',
  light: '浅色',
  ocean: '海蓝',
  forest: '松林',
};

/** 色点用的斜切渐变由 CSS 的 .swatch-* 提供（底色 + 强调色）。 */
const THEME_SWATCH_CLASS: Record<Theme, string> = {
  dark: 'swatch-dark',
  light: 'swatch-light',
  ocean: 'swatch-ocean',
  forest: 'swatch-forest',
};

function isTheme(v: string | null | undefined): v is Theme {
  return v === 'dark' || v === 'light' || v === 'ocean' || v === 'forest';
}

export default function ThemeToggle() {
  // SSR 无 DOM，必须给一个合法初值，否则服务端与客户端渲染出的状态不一致。
  const [theme, setTheme] = useState<Theme>('dark');

  useLayoutEffect(() => {
    const current = document.documentElement.dataset.theme;
    if (isTheme(current)) {
      setTheme(current);
      syncThemeColor(current);
    }

    // 重挂载后把 data-theme 重写回去（生产环境等价于一次无害的幂等写入）。
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isTheme(stored)) {
      document.documentElement.setAttribute('data-theme', stored);
      syncThemeColor(stored);
    }
  }, []);

  function apply(next: Theme) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    syncThemeColor(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 隐私模式 / 配额错误不致命：本次页面生命周期内主题仍然生效，
      // 只是下次访问会回退到默认 dark，这里明确吞掉并保持 UI 一致。
    }
  }

  /**
   * role="radiogroup" 要求方向键切换选中项（原生 <select> 自带这个行为，
   * 换成色点后必须自己补上，否则键盘用户只能 Tab 到整组、无法换主题）。
   */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = THEMES.indexOf(theme);
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % THEMES.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + THEMES.length) % THEMES.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = THEMES.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextTheme = THEMES[nextIndex] ?? THEMES[0];
    apply(nextTheme);
    event.currentTarget
      .querySelector<HTMLButtonElement>(`[data-theme-option="${nextTheme}"]`)
      ?.focus();
  }

  return (
    <div
      className="theme-toggle"
      role="radiogroup"
      aria-label="界面主题"
      onKeyDown={handleKeyDown}
    >
      {THEMES.map((option) => {
        const isActive = theme === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={THEME_LABELS[option]}
            title={`主题：${THEME_LABELS[option]}`}
            // roving tabindex：Tab 只停在当前主题上，组内用方向键移动
            tabIndex={isActive ? 0 : -1}
            data-theme-option={option}
            className={`${THEME_SWATCH_CLASS[option]}${isActive ? ' active' : ''}`}
            onClick={() => apply(option)}
          />
        );
      })}
      <span className="theme-toggle-name" aria-hidden="true">{THEME_LABELS[theme]}</span>
    </div>
  );
}
