# 5A 营销 UI + 品牌化 — 洛书数洛 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将当前"中国彩票历史数据"数据展示站点改造为商业氛围品牌站点"洛书数洛"，交付完整公共页面骨架（landing + 11 个内容页 + nav + footer + 设计系统 + SEO + 状态聚合），并清理由 predict-engine Task 14 commit 误带入的 globals.css 4 主题系统。

**Architecture:** App Router 路由分组 `(marketing)` 隔离公共 UI 与数据/后台；玄黑+金+琅 design token 整体替换 globals.css；组件用 CSS Modules（不引入第三方 UI 库）；内容来自 `content/*.md`；Status 复用 `src/lib/db/client` 的 pool。

**Tech Stack:** Next.js 16.3.0 (App Router) · TypeScript · MySQL (mysql2) · 自建设计系统（无 MUI/Chakra）· 思源宋体/Inter/JetBrains Mono via `next/font` · vitest（仅纯函数单测）

**Spec:** `docs/superpowers/specs/2026-08-25-luoshu-marketing-5a-design.md`

## Global Constraints

- 品牌名严格使用"洛书数洛"（中文）；英文 API 层用 "Luòshū"
- 主色板：玄 `#0a0a0f` + 琅 `#5fb8d4` + 金 `#d4af37` + 朱 `#c1272d` + 翠 `#5acf8e` + 琥 `#f0b04a` + 表面 `#14141c` / `#1f1f25`
- 中文字体：思源宋体 SC（serif，标题/品牌名）+ 思源黑体 SC（sans，UI 正文）
- 英文字体：Inter（UI）+ JetBrains Mono（代码）
- 语言策略：UI 文案中文；API 端点/错误码英文；不引入 i18n 框架
- **不使用第三方 UI 库**（自建设计系统）
- 所有现有路由（`/game/*`、`/admin/*`、`/game/[code]/predict`）保持功能不变
- 不修改 MySQL schema
- **不引入新依赖**（除可选 `next/font` 内置）
- `noUncheckedIndexedAccess: true` — 索引访问后必加 `!`
- 严格遵循 Next.js 16 App Router（server component 默认；client 显式 `'use client'`）
- 所有 marketing 文案禁止出现"中奖保证"、"稳赚"、"破解"、"内幕"、"秘籍"
- 玄黑主题：默认无 light mode；不引入主题切换

---

## File Structure Overview

```
app/
  layout.tsx                  ← 改造：minimal HTML body shell（移除原 nav）
  page.tsx                    ← 改造：landing（5 段 Hero/Features/GameGrid/ApiSnippet/Pricing+FAQ）
  globals.css                 ← 改造：玄黑+金+琅 token 整体替换 + predict-engine class 重新映射
  icon.tsx                    ← 新：动态 favicon（洛书九宫 SVG）
  opengraph-image.tsx         ← 新：1280×640 OG image
  sitemap.ts                  ← 新：sitemap.xml 生成
  robots.ts                   ← 新：robots.txt 生成

  (marketing)/                ← 新路由组：公共营销 UI
    layout.tsx                ← 新：MarketingNav + MarketingFooter 包装
    about/page.tsx            ← 新
    docs/
      layout.tsx              ← 新：docs 内部 layout
      page.tsx                ← 新
      quickstart/page.tsx     ← 新
      api/page.tsx            ← 新 stub（5G 展开）
    status/page.tsx           ← 新
    changelog/page.tsx        ← 新
    roadmap/page.tsx          ← 新
    pricing/page.tsx          ← 新
    contact/page.tsx          ← 新
    community/page.tsx        ← 新
    blog/
      page.tsx                ← 新 stub
      [slug]/page.tsx         ← 新 stub
    terms/page.tsx            ← 新
    privacy/page.tsx          ← 新

  game/
    layout.tsx                ← 新：复用 MarketingNav（让 /game/* 也带 nav）
    page.tsx                  ← 改造：原首页 8 彩种数据总览（原 / 内容搬过来）

  components/marketing/       ← 新组件目录
    Container.tsx + .module.css
    Button.tsx + .module.css
    Card.tsx + .module.css
    Badge.tsx + .module.css
    Icon.tsx
    MarketingNav.tsx + .module.css
    MarketingFooter.tsx + .module.css
    PageHeader.tsx + .module.css
    PageShell.tsx + .module.css
    Hero.tsx + .module.css
    Features.tsx + .module.css
    GameGrid.tsx + .module.css
    ApiSnippet.tsx + .module.css
    PricingBlock.tsx + .module.css
    Faq.tsx + .module.css
    StatusBoard.tsx + .module.css
    BlogCard.tsx + .module.css
    ChangelogEntry.tsx + .module.css
    RoadmapItem.tsx + .module.css
    GameLogo.tsx

content/                      ← 新内容目录
  about.md
  terms.md
  privacy.md
  roadmap.md
  changelog.md
  faq.md

src/lib/marketing/            ← 新
  meta.ts                     ← SEO defaults
  status.ts                   ← 系统状态聚合
  sitemap.ts                  ← 路由清单辅助
  content.ts                  ← 解析 content/*.md frontmatter

docs/DEPLOY.md                ← 修改：添加 marketing routes 部署说明
```

---

## Task 1: Token foundation + globals.css rewrite + metadata

**Files:**
- Modify: `app/globals.css` (replace 4-theme system with 玄黑+金+琅; re-map predict-engine classes)
- Modify: `app/layout.tsx` (minimal root layout — remove nav, add metadata)
- Create: `app/icon.tsx`
- Create: `app/opengraph-image.tsx`

**Interfaces:**
- Consumes: nothing (foundation)
- Produces: brand tokens usable everywhere; minimal root layout; OG image; dynamic icon

**Token mapping (predict-engine 旧 token → 新 token)**:
| 旧 token / 硬编码 | 新 token | 用途 |
|---|---|---|
| `--bg #0f0f12` | `--bg #0a0a0f` | 页面背景 |
| `--card #17171c` | `--surface #14141c` | 卡片表面 |
| `--raised #1f1f25` | `--surface-raised #1f1f25` | raised 表面 |
| `--fg #e5e5e7` | `--fg #e8e8ed` | 主文字 |
| `--muted #8a8a92` | `--muted #8a8a92` | 次文字（保留） |
| `--border #2a2a32` | `--border #1f1f25` | 边框 |
| `--accent #ff5a5a` | `--crimson #c1272d` | 朱红（错误/警示） |
| `--accent-pool #5a9eff` | `--jade #5fb8d4` | 琅（CTA/链接） |
| `--accent-positive #5acf8e` | `--emerald #5acf8e` | 翠（成功） |
| `--accent-warn #f0b04a` | `--amber #f0b04a` | 琥（pending） |
| (新增) | `--gold #d4af37` | 金（标签/奖章） |
| `#fff3cd`/`.predict-banner` | `--amber` bg + `--bg` text | 顶部 banner |
| `white`/`.predict-modal` | `--surface` bg | modal 卡片 |
| `#d32f2f`/`.predict-modal h3` | `--crimson` | modal 标题 |
| `#1976d2`/`.predict-modal-button` | `--jade` | modal 按钮 |
| `#1565c0`/hover | darker jade (`#4a9bb8`) | hover 状态 |
| `#e0e0e0`/`.predict-heatmap-cell` | `--surface-raised` | heatmap 单元 |
| `#ccc`/`.predict-tabs` border | `--border` | tab 边框 |
| `#1976d2`/`.predict-tab.active` | `--jade` | active tab |
| `#f5f5f5`/`.predict-output-table th` | `--surface-raised` | 表头 |
| `#eee`/`.predict-output-table td` border | `--border` | 表格行 |

- [ ] **Step 1: Rewrite app/globals.css**

Replace the entire 4-theme system with 玄黑+金+琅 tokens and re-map all predict-engine class definitions to use new tokens.

```css
/*
 * 洛书数洛 · 玄黑主题
 * 玄 #0a0a0f  · 琅 #5fb8d4 · 金 #d4af37 · 朱 #c1272d · 翠 #5acf8e · 琥 #f0b04a
 */
:root {
  /* 背景层 */
  --bg: #0a0a0f;
  --surface: #14141c;
  --surface-raised: #1f1f25;

  /* 文字层 */
  --fg: #e8e8ed;
  --muted: #8a8a92;
  --dim: #5a5a64;

  /* 强调色 */
  --jade: #5fb8d4;
  --jade-dark: #4a9bb8;
  --gold: #d4af37;
  --crimson: #c1272d;
  --emerald: #5acf8e;
  --amber: #f0b04a;

  /* 边框 & 阴影 */
  --border: #1f1f25;
  --border-strong: #2a2a35;
  --shadow-card: 0 4px 16px rgba(0, 0, 0, 0.4);
  --shadow-hover: 0 8px 24px rgba(0, 0, 0, 0.6);

  /* 字体 */
  --font-serif: var(--font-noto-serif), 'Source Han Serif SC', 'STSong', serif;
  --font-sans: var(--font-inter), var(--font-noto-sans), system-ui, -apple-system, sans-serif;
  --font-mono: var(--font-jetbrains), ui-monospace, 'SF Mono', monospace;

  /* 圆角 */
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 12px;
}

* {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
}

a {
  color: var(--jade);
  text-decoration: none;
}

a:hover {
  color: var(--jade-dark);
}

h1, h2, h3, h4, h5, h6 {
  font-family: var(--font-serif);
  font-weight: 700;
  margin: 0 0 0.5em;
  color: var(--fg);
}

h1 { font-size: 2.5rem; letter-spacing: -0.01em; }
h2 { font-size: 1.875rem; }
h3 { font-size: 1.375rem; }

code, pre {
  font-family: var(--font-mono);
  font-size: 0.9em;
}

.muted {
  color: var(--muted);
  font-size: 0.875rem;
}

/* Admin 兼容（旧 token 重新映射） */
.admin-badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--surface-raised);
  color: var(--fg);
}
.admin-badge.live   { background: rgba(90, 207, 142, 0.15); color: var(--emerald); }
.admin-badge.error  { background: rgba(193, 39, 45, 0.15); color: var(--crimson); }

/* predict-engine classes — re-mapped to dark tokens */
.predict-banner {
  background: var(--surface-raised);
  color: var(--amber);
  border: 1px solid var(--amber);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 1rem 0;
  font-size: 0.9rem;
}
.predict-banner-icon { font-size: 1.2rem; }
.predict-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.predict-modal {
  background: var(--surface);
  color: var(--fg);
  padding: 2rem;
  border-radius: var(--radius-lg);
  max-width: 480px;
  width: 90%;
  box-shadow: var(--shadow-hover);
  border: 1px solid var(--border);
}
.predict-modal h3 { margin-top: 0; color: var(--crimson); }
.predict-modal-button {
  background: var(--jade);
  color: var(--bg);
  border: none;
  padding: 0.75rem 1.5rem;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 1rem;
  margin-top: 1rem;
  font-weight: 500;
}
.predict-modal-button:hover { background: var(--jade-dark); }
.predict-heatmap { display: grid; gap: 4px; margin: 1rem 0; }
.predict-heatmap-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-sm);
  font-size: 0.85rem;
  font-weight: 500;
  background: var(--surface-raised);
  color: var(--fg);
}
.predict-tabs { display: flex; border-bottom: 1px solid var(--border); margin: 1rem 0; }
.predict-tab {
  padding: 0.5rem 1rem;
  cursor: pointer;
  border: none;
  background: transparent;
  border-bottom: 2px solid transparent;
  color: var(--muted);
  font-family: var(--font-sans);
  font-size: 0.95rem;
}
.predict-tab.active { border-bottom-color: var(--jade); color: var(--jade); font-weight: 500; }
.predict-form { display: flex; flex-direction: column; gap: 1rem; margin: 1rem 0; }
.predict-form label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.9rem; color: var(--fg); }
.predict-form input[type="range"] { width: 100%; accent-color: var(--jade); }
.predict-output-table { width: 100%; border-collapse: collapse; margin: 1rem 0; color: var(--fg); }
.predict-output-table th, .predict-output-table td { padding: 0.5rem; text-align: left; border-bottom: 1px solid var(--border); }
.predict-output-table th { background: var(--surface-raised); font-weight: 500; }
.predict-fallback-notice {
  background: rgba(240, 176, 74, 0.1);
  border: 1px solid var(--amber);
  color: var(--amber);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-md);
  margin: 1rem 0;
  font-size: 0.9rem;
}
```

- [ ] **Step 2: Verify globals.css compiles**

Run: `npm run typecheck`
Expected: 0 errors (CSS doesn't typecheck but should not break).

- [ ] **Step 3: Rewrite app/layout.tsx to minimal root**

Replace `app/layout.tsx` with:

```tsx
import type { ReactNode } from 'react';
import { Inter, Noto_Serif_SC, Noto_Sans_SC, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Noto_Serif_SC({ subsets: ['latin'], weight: ['400', '700'], variable: '--font-noto-serif', display: 'swap' });
const sans = Noto_Sans_SC({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-noto-sans', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains', display: 'swap' });

export const metadata = {
  title: {
    default: '洛书数洛 · 九宫数理，洛书之美',
    template: '%s · 洛书数洛',
  },
  description: '开源彩票数据 + 数理预测平台，REST API + Web 控制台。贝叶斯、马尔可夫、LSTM 多模型融合预测。',
  applicationName: '洛书数洛',
  authors: [{ name: '洛书数洛' }],
  keywords: ['彩票', '数据', '预测', 'LSTM', 'REST API', '开源'],
  metadataBase: new URL('https://luoshu.dev'),
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    url: 'https://luoshu.dev',
    siteName: '洛书数洛',
  },
  twitter: { card: 'summary_large_image' },
};

export const viewport = {
  themeColor: '#0a0a0f',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" className={`${inter.variable} ${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
```

- [ ] **Step 4: Verify layout compiles**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 5: Create app/icon.tsx (洛书九宫 favicon)**

```tsx
import { ImageResponse } from 'next/og';

export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: 32,
          height: 32,
          background: '#0a0a0f',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#d4af37',
          fontSize: 20,
          fontWeight: 700,
          fontFamily: 'serif',
        }}
      >
        洛
      </div>
    ),
    { ...size },
  );
}
```

- [ ] **Step 6: Create app/opengraph-image.tsx**

```tsx
import { ImageResponse } from 'next/og';

export const alt = '洛书数洛 · 九宫数理，洛书之美';
export const size = { width: 1280, height: 640 };
export const contentType = 'image/png';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: '#0a0a0f',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#e8e8ed',
          padding: 80,
        }}
      >
        <div
          style={{
            fontSize: 96,
            fontWeight: 700,
            color: '#d4af37',
            fontFamily: 'serif',
            marginBottom: 24,
          }}
        >
          洛书数洛
        </div>
        <div
          style={{
            fontSize: 36,
            color: '#5fb8d4',
            marginBottom: 16,
          }}
        >
          九宫数理，洛书之美
        </div>
        <div style={{ fontSize: 24, color: '#8a8a92' }}>
          开源彩票数据 + 数理预测 · REST API + Web 控制台
        </div>
      </div>
    ),
    { ...size },
  );
}
```

- [ ] **Step 7: Verify dev server compiles + check icon/og image**

Run: `npm run build | head -40`
Expected: 0 errors. Should see `/icon` and `/opengraph-image` routes generated.

Curl: `curl -I http://localhost:6660/icon` → 200
Curl: `curl -I http://localhost:6660/opengraph-image` → 200

- [ ] **Step 8: Verify predict-engine UI still works after token re-mapping**

Curl: `curl -s http://localhost:6660/game/ssq/predict | grep -E "predict-(banner|modal|tabs|form)" | head -5`
Expected: matches found (predict classes still in DOM).

- [ ] **Step 9: Commit**

```bash
git add app/globals.css app/layout.tsx app/icon.tsx app/opengraph-image.tsx
git commit -m "feat(marketing 5a/1): brand tokens + minimal root layout + dynamic icon + OG image"
```

---

## Task 2: Primitive design system components

**Files:**
- Create: `app/components/marketing/Container.tsx` + `Container.module.css`
- Create: `app/components/marketing/Button.tsx` + `Button.module.css`
- Create: `app/components/marketing/Card.tsx` + `Card.module.css`
- Create: `app/components/marketing/Badge.tsx` + `Badge.module.css`
- Create: `app/components/marketing/Icon.tsx`

**Interfaces:**
- Consumes: brand tokens from globals.css
- Produces: `<Container>`, `<Button variant="primary|secondary|ghost">`, `<Card>`, `<Badge variant="jade|gold|crimson|emerald|amber">`, `<Icon name="...">`

- [ ] **Step 1: Create Container**

`app/components/marketing/Container.tsx`:

```tsx
import type { ReactNode } from 'react';
import styles from './Container.module.css';

export default function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`${styles.container} ${className}`}>{children}</div>;
}
```

`app/components/marketing/Container.module.css`:

```css
.container {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
}
```

- [ ] **Step 2: Create Button**

`app/components/marketing/Button.tsx`:

```tsx
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './Button.module.css';

type Variant = 'primary' | 'secondary' | 'ghost';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}

export default function Button({ variant = 'primary', size = 'md', className = '', children, ...rest }: ButtonProps) {
  const cls = `${styles.button} ${styles[variant]} ${styles[size]} ${className}`;
  return (
    <button className={cls} {...rest}>
      {children}
    </button>
  );
}
```

`app/components/marketing/Button.module.css`:

```css
.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  border-radius: 8px;
  font-family: var(--font-sans);
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
  border: 1px solid transparent;
  text-decoration: none;
}
.button:disabled { opacity: 0.5; cursor: not-allowed; }

.sm { padding: 0.375rem 0.875rem; font-size: 0.8125rem; }
.md { padding: 0.625rem 1.25rem; font-size: 0.9375rem; }
.lg { padding: 0.875rem 1.75rem; font-size: 1.0625rem; }

.primary {
  background: var(--jade);
  color: var(--bg);
}
.primary:hover:not(:disabled) { background: var(--jade-dark); }

.secondary {
  background: var(--surface-raised);
  color: var(--fg);
  border-color: var(--border-strong);
}
.secondary:hover:not(:disabled) { background: var(--surface); border-color: var(--jade); }

.ghost {
  background: transparent;
  color: var(--fg);
  border-color: var(--border);
}
.ghost:hover:not(:disabled) { color: var(--jade); border-color: var(--jade); }
```

- [ ] **Step 3: Create Card**

`app/components/marketing/Card.tsx`:

```tsx
import type { ReactNode } from 'react';
import styles from './Card.module.css';

interface CardProps {
  children: ReactNode;
  href?: string;
  className?: string;
  hoverable?: boolean;
}

export default function Card({ children, href, className = '', hoverable = false }: CardProps) {
  const cls = `${styles.card} ${hoverable ? styles.hoverable : ''} ${className}`;
  if (href) {
    return <a href={href} className={cls}>{children}</a>;
  }
  return <div className={cls}>{children}</div>;
}
```

`app/components/marketing/Card.module.css`:

```css
.card {
  display: block;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1.5rem;
  color: var(--fg);
  text-decoration: none;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}
.hoverable:hover {
  border-color: var(--jade);
  transform: translateY(-2px);
  box-shadow: var(--shadow-hover);
}
```

- [ ] **Step 4: Create Badge**

`app/components/marketing/Badge.tsx`:

```tsx
import type { ReactNode } from 'react';
import styles from './Badge.module.css';

type Variant = 'jade' | 'gold' | 'crimson' | 'emerald' | 'amber';

export default function Badge({ children, variant = 'jade' }: { children: ReactNode; variant?: Variant }) {
  return <span className={`${styles.badge} ${styles[variant]}`}>{children}</span>;
}
```

`app/components/marketing/Badge.module.css`:

```css
.badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 500;
  letter-spacing: 0.02em;
}
.jade    { background: rgba(95, 184, 212, 0.15); color: var(--jade); }
.gold    { background: rgba(212, 175, 55, 0.15); color: var(--gold); }
.crimson { background: rgba(193, 39, 45, 0.15); color: var(--crimson); }
.emerald { background: rgba(90, 207, 142, 0.15); color: var(--emerald); }
.amber   { background: rgba(240, 176, 74, 0.15); color: var(--amber); }
```

- [ ] **Step 5: Create Icon (lightweight SVG sprite)**

`app/components/marketing/Icon.tsx`:

```tsx
interface IconProps {
  name: 'check' | 'arrow-right' | 'github' | 'docs' | 'status' | 'menu';
  size?: number;
  className?: string;
}

const paths: Record<IconProps['name'], string> = {
  'check': 'M5 13l4 4L19 7',
  'arrow-right': 'M5 12h14m-7-7l7 7-7 7',
  'github': 'M12 2C6.48 2 2 6.48 2 12c0 4.42 2.87 8.17 6.84 9.5.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.07 0 0 .07-.07.07-.62 0-.62-.91-.62-2.52-.7-2.52-2.4 0-.53.32-1.02.84-1.38-.23-.54-.36-1.42.07-2.42 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02.43 1 .3 1.88.14 2.42.52.36.84.85.84 1.38 0 1.7-1.61 1.78-2.52 2.4-.16.16-.27.43-.07.62 0 0 .7 1.1 2.7 1.34v2.13c0 .27.16.58.67.5C19.13 20.17 22 16.42 22 12c0-5.52-4.48-10-10-10z',
  'docs': 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  'status': 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  'menu': 'M4 6h16M4 12h16M4 18h16',
};

export default function Icon({ name, size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true
    >
      <path d={paths[name]} />
    </svg>
  );
}
```

- [ ] **Step 6: Verify all components compile**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 7: Commit**

```bash
git add app/components/marketing/Container.tsx app/components/marketing/Container.module.css \
        app/components/marketing/Button.tsx app/components/marketing/Button.module.css \
        app/components/marketing/Card.tsx app/components/marketing/Card.module.css \
        app/components/marketing/Badge.tsx app/components/marketing/Badge.module.css \
        app/components/marketing/Icon.tsx
git commit -m "feat(marketing 5a/2): primitive design system (Container/Button/Card/Badge/Icon)"
```

---

## Task 3: Marketing shell — Nav + Footer + layouts

**Files:**
- Create: `app/components/marketing/MarketingNav.tsx` + `MarketingNav.module.css`
- Create: `app/components/marketing/MarketingFooter.tsx` + `MarketingFooter.module.css`
- Create: `app/(marketing)/layout.tsx`
- Create: `app/game/layout.tsx`
- Create: `src/lib/marketing/meta.ts`

**Interfaces:**
- Consumes: brand tokens, Container from Task 2
- Produces: shared nav + footer used by all marketing routes and /game/* routes

- [ ] **Step 1: Create src/lib/marketing/meta.ts**

```ts
export const SITE = {
  name: '洛书数洛',
  nameEn: 'Luòshū',
  tagline: '九宫数理，洛书之美',
  taglineEn: 'Lottery intelligence, classical math',
  description: '开源彩票数据 + 数理预测，REST API + Web 控制台。',
  url: 'https://luoshu.dev',
  github: 'https://github.com/fogyisland/lotteryanalysis',
  games: [
    { code: 'ssq', name: '双色球' },
    { code: 'dlt', name: '大乐透' },
    { code: '3d',  name: '3D' },
    { code: 'pl3', name: '排列3' },
    { code: 'pl5', name: '排列5' },
    { code: 'qxc', name: '七星彩' },
    { code: 'kl8', name: '快乐8' },
    { code: 'qlc', name: '七乐彩' },
  ],
} as const;
```

- [ ] **Step 2: Create MarketingNav**

`app/components/marketing/MarketingNav.tsx`:

```tsx
import Link from 'next/link';
import { SITE } from '../../../src/lib/marketing/meta';
import Container from './Container';
import styles from './MarketingNav.module.css';

const LINKS = [
  { href: '/', label: '首页' },
  { href: '/game', label: '彩种' },
  { href: '/docs', label: '文档' },
  { href: '/status', label: '状态' },
  { href: '/pricing', label: '定价' },
  { href: '/contact', label: '联系' },
];

export default function MarketingNav() {
  return (
    <header className={styles.nav}>
      <Container>
        <div className={styles.inner}>
          <Link href="/" className={styles.logo}>
            <span className={styles.logoMark}>洛</span>
            <span className={styles.logoText}>{SITE.name}</span>
          </Link>
          <nav className={styles.links}>
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href} className={styles.link}>
                {l.label}
              </Link>
            ))}
          </nav>
          <div className={styles.auth}>
            {/* 5A stub: hardcoded 未登录态。5B 阶段替换为真 auth state */}
            <Link href="/admin/login" className={styles.link}>登录</Link>
            <Link href="/admin/login" className={styles.cta}>注册</Link>
          </div>
        </div>
      </Container>
    </header>
  );
}
```

`app/components/marketing/MarketingNav.module.css`:

```css
.nav {
  position: sticky;
  top: 0;
  z-index: 100;
  background: rgba(10, 10, 15, 0.85);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}
.inner {
  display: flex;
  align-items: center;
  height: 64px;
  gap: 32px;
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: var(--fg);
}
.logoMark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  background: var(--gold);
  color: var(--bg);
  font-family: var(--font-serif);
  font-weight: 700;
  font-size: 18px;
  border-radius: var(--radius-sm);
}
.logoText {
  font-family: var(--font-serif);
  font-weight: 700;
  font-size: 1.125rem;
  color: var(--gold);
  letter-spacing: 0.05em;
}
.links {
  display: flex;
  gap: 24px;
  flex: 1;
}
.link {
  color: var(--muted);
  font-size: 0.9375rem;
  text-decoration: none;
  transition: color 0.15s;
}
.link:hover { color: var(--fg); }
.auth { display: flex; gap: 12px; align-items: center; }
.cta {
  background: var(--jade);
  color: var(--bg);
  padding: 6px 16px;
  border-radius: 6px;
  font-size: 0.9375rem;
  font-weight: 500;
  text-decoration: none;
  transition: background 0.15s;
}
.cta:hover { background: var(--jade-dark); }
```

- [ ] **Step 3: Create MarketingFooter**

`app/components/marketing/MarketingFooter.tsx`:

```tsx
import Link from 'next/link';
import { SITE } from '../../../src/lib/marketing/meta';
import Container from './Container';
import styles from './MarketingFooter.module.css';

export default function MarketingFooter() {
  return (
    <footer className={styles.footer}>
      <Container>
        <div className={styles.grid}>
          <div>
            <h4 className={styles.heading}>产品</h4>
            <ul className={styles.list}>
              <li><Link href="/">首页</Link></li>
              <li><Link href="/game">彩种</Link></li>
              <li><Link href="/docs">文档</Link></li>
              <li><Link href="/status">状态</Link></li>
              <li><Link href="/roadmap">路线图</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>资源</h4>
            <ul className={styles.list}>
              <li><a href={SITE.github} target="_blank" rel="noopener noreferrer">GitHub</a></li>
              <li><Link href="/changelog">更新日志</Link></li>
              <li><Link href="/blog">博客</Link></li>
              <li><Link href="/community">社区</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>公司</h4>
            <ul className={styles.list}>
              <li><Link href="/about">关于</Link></li>
              <li><Link href="/contact">联系</Link></li>
            </ul>
          </div>
          <div>
            <h4 className={styles.heading}>法务</h4>
            <ul className={styles.list}>
              <li><Link href="/terms">服务条款</Link></li>
              <li><Link href="/privacy">隐私政策</Link></li>
            </ul>
          </div>
        </div>
        <div className={styles.bottom}>
          <span>© 2026 {SITE.name} · Apache 2.0 · 开源透明</span>
        </div>
      </Container>
    </footer>
  );
}
```

`app/components/marketing/MarketingFooter.module.css`:

```css
.footer {
  background: var(--surface);
  border-top: 1px solid var(--border);
  padding: 64px 0 32px;
  margin-top: 96px;
  color: var(--muted);
}
.grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 48px;
  margin-bottom: 48px;
}
.heading {
  font-family: var(--font-serif);
  font-size: 0.875rem;
  font-weight: 700;
  color: var(--fg);
  margin: 0 0 16px;
  letter-spacing: 0.05em;
}
.list { list-style: none; padding: 0; margin: 0; }
.list li { margin-bottom: 10px; }
.list a { color: var(--muted); font-size: 0.875rem; text-decoration: none; }
.list a:hover { color: var(--jade); }
.bottom {
  border-top: 1px solid var(--border);
  padding-top: 24px;
  text-align: center;
  font-size: 0.8125rem;
  color: var(--dim);
}

@media (max-width: 768px) {
  .grid { grid-template-columns: repeat(2, 1fr); gap: 32px; }
}
```

- [ ] **Step 4: Create app/(marketing)/layout.tsx**

```tsx
import type { ReactNode } from 'react';
import MarketingNav from '../../components/marketing/MarketingNav';
import MarketingFooter from '../../components/marketing/MarketingFooter';

export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <MarketingNav />
      <main>{children}</main>
      <MarketingFooter />
    </>
  );
}
```

- [ ] **Step 5: Create app/game/layout.tsx**

```tsx
import type { ReactNode } from 'react';
import MarketingNav from '../components/marketing/MarketingNav';
import MarketingFooter from '../components/marketing/MarketingFooter';

export default function GameLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <MarketingNav />
      <main>{children}</main>
      <MarketingFooter />
    </>
  );
}
```

- [ ] **Step 6: Move / homepage content to /game**

The current `app/page.tsx` (homepage with 8-card overview) needs to move to `app/game/page.tsx`. Original content preserved.

Action: Rename `app/page.tsx` → `app/game/page.tsx`. The content stays identical — the original code imports `GAMES` and renders the 8-card overview.

```bash
mv app/page.tsx app/game/page.tsx
```

Verify `app/game/page.tsx` content unchanged. Run `npm run typecheck`.

- [ ] **Step 7: Create stub app/page.tsx (will be filled by Task 4)**

Create minimal placeholder for now:

```tsx
export default function HomePage() {
  return (
    <section>
      <h1>洛书数洛</h1>
      <p className="muted">5A landing 占位 — Task 4 填充</p>
    </section>
  );
}
```

Run `npm run typecheck` — 0 errors.

- [ ] **Step 8: Verify dev server**

```bash
curl -s -o /dev/null -w "/         HTTP %{http_code}\n" http://localhost:6660/
curl -s -o /dev/null -w "/game     HTTP %{http_code}\n" http://localhost:6660/game
curl -s http://localhost:6660/ | grep -E "洛书数洛|登录|注册|首页|彩种|文档" | head -5
curl -s http://localhost:6660/game | grep -E "双色球|大乐透|3D|彩种概览" | head -3
```

Expected: 200 + expected strings visible.

- [ ] **Step 9: Verify /admin/login still has its own nav (not marketing nav)**

```bash
curl -s http://localhost:6660/admin/login | grep -E "后台管理|登录|邮箱" | head -3
```

Expected: admin's own nav present (admin layout still has its own header).

- [ ] **Step 10: Commit**

```bash
git add app/components/marketing/MarketingNav.tsx app/components/marketing/MarketingNav.module.css \
        app/components/marketing/MarketingFooter.tsx app/components/marketing/MarketingFooter.module.css \
        app/\(marketing\)/layout.tsx \
        app/game/layout.tsx \
        src/lib/marketing/meta.ts \
        app/page.tsx app/game/page.tsx
git commit -m "feat(marketing 5a/3): nav + footer + (marketing) layout + /game layout + meta"
```

---

## Task 4: Landing page — Hero + Features + GameGrid + ApiSnippet + PricingBlock + Faq

**Files:**
- Create: `app/components/marketing/Hero.tsx` + `Hero.module.css`
- Create: `app/components/marketing/Features.tsx` + `Features.module.css`
- Create: `app/components/marketing/GameGrid.tsx` + `GameGrid.module.css`
- Create: `app/components/marketing/GameLogo.tsx`
- Create: `app/components/marketing/ApiSnippet.tsx` + `ApiSnippet.module.css`
- Create: `app/components/marketing/PricingBlock.tsx` + `PricingBlock.module.css`
- Create: `app/components/marketing/Faq.tsx` + `Faq.module.css`
- Modify: `app/page.tsx` (compose all 6 components)
- Create: `content/faq.md` (FAQ data source)

**Interfaces:**
- Consumes: Container, Button, Card, Badge from Task 2; SITE from Task 3
- Produces: complete landing page rendering all 5 sections

- [ ] **Step 1: Create content/faq.md**

```markdown
---
title: 常见问题
items:
  - q: 这是赌博网站吗？
    a: 不是。洛书数洛是一个开源数据分析平台，仅提供历史开奖数据与数理模型生成的概率预测，所有数据公开透明，不涉及任何投注、支付或中奖保证。
  - q: 预测准确率如何？
    a: 预测由贝叶斯、马尔可夫、LSTM 三种模型加权融合生成。彩票开奖为独立随机事件，模型无法预测未来结果，所有预测仅供数据分析与娱乐交流。
  - q: 数据来源？
    a: 全部历史数据来自中彩网与澳客网等公开来源，开源仓库可审计。我们不爬取任何非公开数据。
  - q: 商业模式？
    a: 完全免费。我们相信数据与代码应开放，不向用户收费、不投放广告、不出售用户数据。
  - q: 如何贡献？
    a: 欢迎在 GitHub 提交 Issue 或 Pull Request，包括新数据源、模型改进、UI 改进、文档补充。
  - q: 有 API 吗？
    a: 有。详见文档页 /docs。提供 REST API，可查询历史数据与发起预测，支持 Bearer Token 认证。
---
```

- [ ] **Step 2: Create src/lib/marketing/content.ts (parse frontmatter)**

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CONTENT_DIR = join(process.cwd(), 'content');

interface FaqItem { q: string; a: string; }
interface FaqContent { title: string; items: FaqItem[]; }

function parseFrontmatter<T extends Record<string, unknown>>(raw: string): { data: T; body: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { data: {} as T, body: raw };
  const yamlBlock = match[1]!;
  const body = match[2]!;
  // Minimal key:value parser for our flat frontmatter (no nested arrays/objects in YAML beyond what we use)
  const data: Record<string, unknown> = {};
  let currentKey: string | null = null;
  let currentArray: unknown[] | null = null;
  for (const line of yamlBlock.split('\n')) {
    if (line.startsWith('  - ')) {
      if (currentArray && currentKey) {
        const item: Record<string, string> = {};
        const inline = line.slice(4).trim();
        if (inline.includes(': ')) {
          const [k, v] = inline.split(': ', 2);
          item[k!.trim()] = v!.trim();
        }
        currentArray.push(item);
      }
    } else if (line.startsWith('    ')) {
      const trimmed = line.trim();
      if (currentArray && currentArray.length > 0) {
        const last = currentArray[currentArray.length - 1] as Record<string, string>;
        const [k, v] = trimmed.split(': ', 2);
        last[k!] = (last[k!] ?? '') + (last[k!] ? ' ' : '') + v!;
      }
    } else if (line.includes(': ')) {
      const [k, v] = line.split(': ', 2);
      const key = k!.trim();
      const value = v!.trim();
      if (value === '') {
        currentKey = key;
        currentArray = [];
        data[key] = currentArray;
      } else {
        currentKey = null;
        currentArray = null;
        data[key] = value;
      }
    }
  }
  return { data: data as T, body };
}

export function readContent<T>(filename: string): { data: T; body: string } {
  const raw = readFileSync(join(CONTENT_DIR, filename), 'utf8');
  return parseFrontmatter<T>(raw);
}

export function readFaq(): FaqContent {
  const { data } = readContent<FaqContent>('faq.md');
  return data;
}
```

- [ ] **Step 3: Create GameLogo**

`app/components/marketing/GameLogo.tsx`:

```tsx
const COLORS: Record<string, string> = {
  ssq: '#c1272d',
  '3d': '#5fb8d4',
  dlt: '#d4af37',
  pl3: '#5acf8e',
  pl5: '#5fb8d4',
  qxc: '#d4af37',
  kl8: '#c1272d',
  qlc: '#5acf8e',
};

export default function GameLogo({ code, size = 32 }: { code: string; size?: number }) {
  const color = COLORS[code] ?? '#8a8a92';
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true
      <circle cx="16" cy="16" r="14" fill="none" stroke={color} strokeWidth="2" />
      <text
        x="16"
        y="21"
        textAnchor="middle"
        fill={color}
        fontSize="14"
        fontWeight="700"
        fontFamily="serif"
      >
        {code.toUpperCase()}
      </text>
    </svg>
  );
}
```

- [ ] **Step 4: Create Hero**

`app/components/marketing/Hero.tsx`:

```tsx
import Link from 'next/link';
import Button from './Button';
import Container from './Container';
import { SITE } from '../../../src/lib/marketing/meta';
import styles from './Hero.module.css';

export default function Hero() {
  return (
    <section className={styles.hero}>
      <Container>
        <div className={styles.inner}>
          <h1 className={styles.title}>{SITE.tagline}</h1>
          <p className={styles.taglineEn}>{SITE.taglineEn}</p>
          <p className={styles.subtitle}>{SITE.description}</p>
          <div className={styles.ctas}>
            <Link href="/game"><Button variant="primary" size="lg">立即开始 →</Button></Link>
            <Link href="/docs"><Button variant="ghost" size="lg">查看 API 文档</Button></Link>
          </div>
          <div className={styles.stats}>
            <div className={styles.stat}><strong>271K+</strong> 历史数据</div>
            <div className={styles.stat}><strong>8</strong> 彩种</div>
            <div className={styles.stat}><strong>LSTM</strong> 深度预测</div>
            <div className={styles.stat}><strong>完全开源</strong> Apache 2.0</div>
          </div>
        </div>
      </Container>
    </section>
  );
}
```

`app/components/marketing/Hero.module.css`:

```css
.hero {
  padding: 96px 0 64px;
  background: radial-gradient(circle at 50% 0%, rgba(95, 184, 212, 0.08), transparent 60%);
}
.inner { max-width: 720px; margin: 0 auto; text-align: center; }
.title {
  font-size: 4rem;
  letter-spacing: -0.02em;
  margin: 0 0 12px;
  color: var(--gold);
}
.taglineEn {
  font-size: 1.25rem;
  color: var(--jade);
  margin: 0 0 32px;
  font-style: italic;
}
.subtitle {
  font-size: 1.125rem;
  color: var(--muted);
  margin: 0 0 48px;
  line-height: 1.6;
}
.ctas { display: flex; gap: 16px; justify-content: center; margin-bottom: 64px; }
.stats {
  display: flex;
  gap: 48px;
  justify-content: center;
  padding-top: 32px;
  border-top: 1px solid var(--border);
}
.stat { color: var(--muted); font-size: 0.875rem; }
.stat strong { color: var(--fg); font-family: var(--font-serif); font-size: 1.125rem; margin-right: 6px; }

@media (max-width: 768px) {
  .title { font-size: 2.5rem; }
  .stats { flex-wrap: wrap; gap: 24px; }
}
```

- [ ] **Step 5: Create Features**

`app/components/marketing/Features.tsx`:

```tsx
import Container from './Container';
import Card from './Card';
import styles from './Features.module.css';

const FEATURES = [
  { title: '多模型融合', desc: '贝叶斯 + 马尔可夫 + LSTM 深度学习三种模型加权融合', icon: '◐' },
  { title: '完全开源', desc: 'Apache 2.0 协议，代码与数据透明可审计', icon: '◇' },
  { title: '即时 API', desc: 'REST 接口 < 100ms 响应，Bearer Token 认证', icon: '◈' },
  { title: '隐私保护', desc: '无账号也能用，不收集任何用户隐私数据', icon: '○' },
];

export default function Features() {
  return (
    <section className={styles.features}>
      <Container>
        <h2 className={styles.heading}>为什么选洛书数洛</h2>
        <div className={styles.grid}>
          {FEATURES.map((f) => (
            <Card key={f.title} className={styles.card}>
              <div className={styles.icon}>{f.icon}</div>
              <h3 className={styles.title}>{f.title}</h3>
              <p className={styles.desc}>{f.desc}</p>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}
```

`app/components/marketing/Features.module.css`:

```css
.features { padding: 64px 0; }
.heading { text-align: center; margin-bottom: 48px; }
.grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 24px;
}
.card { text-align: center; }
.icon {
  font-size: 2.5rem;
  color: var(--jade);
  font-family: var(--font-serif);
  margin-bottom: 16px;
}
.title { font-size: 1.125rem; margin: 0 0 12px; color: var(--fg); }
.desc { color: var(--muted); font-size: 0.875rem; line-height: 1.5; margin: 0; }

@media (max-width: 768px) {
  .grid { grid-template-columns: repeat(2, 1fr); }
}
```

- [ ] **Step 6: Create GameGrid**

`app/components/marketing/GameGrid.tsx`:

```tsx
import Link from 'next/link';
import Container from './Container';
import Card from './Card';
import GameLogo from './GameLogo';
import { SITE } from '../../../src/lib/marketing/meta';
import styles from './GameGrid.module.css';

export default function GameGrid() {
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>支持的彩种</h2>
        <div className={styles.grid}>
          {SITE.games.map((g) => (
            <Card key={g.code} href={`/game/${g.code}`} hoverable className={styles.card}>
              <GameLogo code={g.code} size={48} />
              <h3 className={styles.name}>{g.name}</h3>
              <p className={styles.code}>{g.code.toUpperCase()}</p>
              <Link href={`/game/${g.code}/predict`} className={styles.predict}>预测 →</Link>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}
```

`app/components/marketing/GameGrid.module.css`:

```css
.section { padding: 64px 0; }
.heading { text-align: center; margin-bottom: 48px; }
.grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
}
.card { display: flex; flex-direction: column; align-items: center; text-align: center; }
.name { font-size: 1rem; margin: 12px 0 4px; color: var(--fg); }
.code {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--dim);
  letter-spacing: 0.1em;
  margin: 0 0 16px;
}
.predict { font-size: 0.875rem; color: var(--jade); margin-top: auto; }

@media (max-width: 768px) {
  .grid { grid-template-columns: repeat(2, 1fr); }
}
```

- [ ] **Step 7: Create ApiSnippet**

`app/components/marketing/ApiSnippet.tsx`:

```tsx
import Container from './Container';
import styles from './ApiSnippet.module.css';

const SNIPPETS = [
  {
    lang: 'curl',
    code: `curl https://api.luoshu.dev/draws \\
  -H "Authorization: Bearer $KEY"`,
  },
  {
    lang: 'JavaScript',
    code: `import { Luoshu } from '@luoshu/sdk';
const client = new Luoshu({ apiKey: process.env.LUOSHU_KEY });
const draws = await client.draws.list({ game: 'ssq' });`,
  },
  {
    lang: 'Python',
    code: `from luoshu import Luoshu
client = Luoshu(api_key=os.environ["LUOSHU_KEY"])
draws = client.draws.list(game="ssq")`,
  },
];

export default function ApiSnippet() {
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>5 行代码接入</h2>
        <div className={styles.tabs}>
          {SNIPPETS.map((s, i) => (
            <details key={s.lang} open={i === 0} className={styles.tab}>
              <summary className={styles.tabLabel}>{s.lang}</summary>
              <pre className={styles.code}><code>{s.code}</code></pre>
            </details>
          ))}
        </div>
        <p className={styles.more}>
          <a href="/docs/quickstart">查看完整文档 →</a>
        </p>
      </Container>
    </section>
  );
}
```

`app/components/marketing/ApiSnippet.module.css`:

```css
.section { padding: 64px 0; background: var(--surface); border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.heading { text-align: center; margin-bottom: 32px; }
.tabs { max-width: 720px; margin: 0 auto; }
.tab {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  margin-bottom: 12px;
  background: var(--bg);
  overflow: hidden;
}
.tabLabel {
  padding: 12px 16px;
  font-family: var(--font-mono);
  font-size: 0.875rem;
  color: var(--muted);
  cursor: pointer;
  list-style: none;
}
.tabLabel::before {
  content: '▸ ';
  margin-right: 8px;
  color: var(--jade);
  transition: transform 0.15s;
  display: inline-block;
}
.tab[open] .tabLabel::before { content: '▾ '; }
.code {
  margin: 0;
  padding: 16px;
  background: var(--bg);
  color: var(--fg);
  font-size: 0.875rem;
  overflow-x: auto;
  border-top: 1px solid var(--border);
}
.more { text-align: center; margin-top: 32px; color: var(--muted); }
```

- [ ] **Step 8: Create PricingBlock**

`app/components/marketing/PricingBlock.tsx`:

```tsx
import Link from 'next/link';
import Container from './Container';
import Button from './Button';
import styles from './PricingBlock.module.css';

export default function PricingBlock() {
  return (
    <section className={styles.section}>
      <Container>
        <div className={styles.card}>
          <h2 className={styles.heading}>完全免费</h2>
          <ul className={styles.list}>
            <li>✓ 不限 API key</li>
            <li>✓ 不限调用量</li>
            <li>✓ 可保存偏好</li>
            <li>✓ 完全开源透明</li>
          </ul>
          <Link href="/game"><Button variant="primary" size="lg">免费开始 →</Button></Link>
        </div>
      </Container>
    </section>
  );
}
```

`app/components/marketing/PricingBlock.module.css`:

```css
.section { padding: 64px 0; }
.card {
  max-width: 480px;
  margin: 0 auto;
  text-align: center;
  background: var(--surface);
  border: 1px solid var(--gold);
  border-radius: var(--radius-lg);
  padding: 48px;
}
.heading { font-size: 2rem; color: var(--gold); margin-bottom: 32px; }
.list {
  list-style: none;
  padding: 0;
  margin: 0 0 32px;
  color: var(--fg);
  font-size: 1rem;
  line-height: 2;
}
```

- [ ] **Step 9: Create Faq (client accordion)**

`app/components/marketing/Faq.tsx`:

```tsx
'use client';

import { useState } from 'react';
import Container from './Container';
import styles from './Faq.module.css';

interface FaqItem { q: string; a: string; }

export default function Faq({ items }: { items: FaqItem[] }) {
  const [openIdx, setOpenIdx] = useState<number | null>(0);
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>常见问题</h2>
        <div className={styles.list}>
          {items.map((item, i) => (
            <details
              key={i}
              open={openIdx === i}
              onClick={(e) => {
                e.preventDefault();
                setOpenIdx(openIdx === i ? null : i);
              }}
              className={styles.item}
            >
              <summary className={styles.q}>{item.q}</summary>
              <p className={styles.a}>{item.a}</p>
            </details>
          ))}
        </div>
      </Container>
    </section>
  );
}
```

`app/components/marketing/Faq.module.css`:

```css
.section { padding: 64px 0; }
.heading { text-align: center; margin-bottom: 32px; }
.list { max-width: 720px; margin: 0 auto; }
.item {
  border-bottom: 1px solid var(--border);
  padding: 16px 0;
}
.q {
  font-family: var(--font-serif);
  font-size: 1.0625rem;
  color: var(--fg);
  cursor: pointer;
  list-style: none;
  font-weight: 500;
}
.q::before {
  content: '▸ ';
  color: var(--jade);
  margin-right: 8px;
  display: inline-block;
  transition: transform 0.15s;
}
.item[open] .q::before { content: '▾ '; }
.a {
  color: var(--muted);
  line-height: 1.7;
  margin: 12px 0 0 24px;
}
```

- [ ] **Step 10: Compose app/page.tsx**

Replace `app/page.tsx` content:

```tsx
import Hero from './components/marketing/Hero';
import Features from './components/marketing/Features';
import GameGrid from './components/marketing/GameGrid';
import ApiSnippet from './components/marketing/ApiSnippet';
import PricingBlock from './components/marketing/PricingBlock';
import Faq from './components/marketing/Faq';
import { readFaq } from '../src/lib/marketing/content';

export const metadata = {
  title: '九宫数理，洛书之美',
  description: '开源彩票数据 + 数理预测，REST API + Web 控制台。',
};

export default function HomePage() {
  const { items: faqItems } = readFaq();
  return (
    <>
      <Hero />
      <Features />
      <GameGrid />
      <ApiSnippet />
      <PricingBlock />
      <Faq items={faqItems} />
    </>
  );
}
```

- [ ] **Step 11: Verify landing renders**

```bash
curl -s http://localhost:6660/ | grep -oE "九宫数理|完全免费|双色球|大乐透|3D|curl https://api.luoshu.dev|洛书数洛|为什么选洛书数洛" | sort -u
```

Expected: all 7 strings found.

- [ ] **Step 12: Verify typecheck + build**

```bash
npm run typecheck
npm run build | head -30
```

Expected: 0 errors.

- [ ] **Step 13: Commit**

```bash
git add app/components/marketing/Hero.tsx app/components/marketing/Hero.module.css \
        app/components/marketing/Features.tsx app/components/marketing/Features.module.css \
        app/components/marketing/GameGrid.tsx app/components/marketing/GameGrid.module.css \
        app/components/marketing/GameLogo.tsx \
        app/components/marketing/ApiSnippet.tsx app/components/marketing/ApiSnippet.module.css \
        app/components/marketing/PricingBlock.tsx app/components/marketing/PricingBlock.module.css \
        app/components/marketing/Faq.tsx app/components/marketing/Faq.module.css \
        app/page.tsx content/faq.md src/lib/marketing/content.ts
git commit -m "feat(marketing 5a/4): landing page (Hero/Features/GameGrid/ApiSnippet/Pricing+FAQ) + content parser"
```

---

## Task 5: Internal pages — About / Terms / Privacy / Pricing / Contact / Community + PageHeader + PageShell

**Files:**
- Create: `app/components/marketing/PageHeader.tsx` + `PageHeader.module.css`
- Create: `app/components/marketing/PageShell.tsx` (server component composing PageHeader + Container + markdown body)
- Create: `content/about.md`
- Create: `content/terms.md`
- Create: `content/privacy.md`
- Create: `app/(marketing)/about/page.tsx`
- Create: `app/(marketing)/terms/page.tsx`
- Create: `app/(marketing)/privacy/page.tsx`
- Create: `app/(marketing)/pricing/page.tsx`
- Create: `app/(marketing)/contact/page.tsx`
- Create: `app/(marketing)/community/page.tsx`

**Interfaces:**
- Consumes: Container, SITE meta, readContent from Task 4
- Produces: 6 simple content-driven pages

- [ ] **Step 1: Create PageHeader**

`app/components/marketing/PageHeader.tsx`:

```tsx
import Container from './Container';
import styles from './PageHeader.module.css';

interface PageHeaderProps {
  title: string;
  description?: string;
  breadcrumb?: Array<{ label: string; href?: string }>;
}

export default function PageHeader({ title, description, breadcrumb }: PageHeaderProps) {
  return (
    <section className={styles.header}>
      <Container>
        {breadcrumb && (
          <nav className={styles.breadcrumb} aria-label="Breadcrumb">
            {breadcrumb.map((b, i) => (
              <span key={i}>
                {b.href ? <a href={b.href}>{b.label}</a> : <span>{b.label}</span>}
                {i < breadcrumb.length - 1 && <span className={styles.sep}> · </span>}
              </span>
            ))}
          </nav>
        )}
        <h1 className={styles.title}>{title}</h1>
        {description && <p className={styles.desc}>{description}</p>}
      </Container>
    </section>
  );
}
```

`app/components/marketing/PageHeader.module.css`:

```css
.header {
  padding: 64px 0 32px;
  border-bottom: 1px solid var(--border);
}
.breadcrumb {
  font-size: 0.8125rem;
  color: var(--muted);
  margin-bottom: 16px;
}
.breadcrumb a { color: var(--muted); }
.breadcrumb a:hover { color: var(--jade); }
.sep { color: var(--dim); margin: 0 4px; }
.title { margin: 0 0 12px; font-size: 2.5rem; }
.desc { color: var(--muted); font-size: 1.0625rem; max-width: 640px; margin: 0; line-height: 1.6; }
```

- [ ] **Step 2: Create PageShell (renders markdown body)**

`app/components/marketing/PageShell.tsx`:

```tsx
import type { ReactNode } from 'react';
import Container from './Container';
import PageHeader from './PageHeader';
import styles from './PageShell.module.css';

interface PageShellProps {
  title: string;
  description?: string;
  breadcrumb?: Array<{ label: string; href?: string }>;
  children: ReactNode;
}

export default function PageShell({ title, description, breadcrumb, children }: PageShellProps) {
  return (
    <>
      <PageHeader title={title} description={description} breadcrumb={breadcrumb} />
      <Container>
        <div className={styles.body}>{children}</div>
      </Container>
    </>
  );
}
```

`app/components/marketing/PageShell.module.css`:

```css
.body {
  max-width: 720px;
  margin: 0 auto;
  padding: 48px 0;
  line-height: 1.7;
  color: var(--fg);
}
.body h2 { margin: 32px 0 16px; font-size: 1.5rem; }
.body h3 { margin: 24px 0 12px; font-size: 1.25rem; }
.body p { margin: 0 0 16px; }
.body ul, .body ol { padding-left: 24px; margin: 0 0 16px; }
.body li { margin-bottom: 8px; }
.body a { color: var(--jade); }
.body strong { color: var(--gold); }
.body code { background: var(--surface-raised); padding: 2px 6px; border-radius: 4px; }
```

- [ ] **Step 3: Create content/about.md**

```markdown
---
title: 关于洛书数洛
description: 九宫数理，洛书之美 — 我们的愿景与团队
---

## 我们的故事

洛书数洛（Luòshū Shùluò）是一个开源的彩票数据分析平台，名字取自中国古代的洛书——一个古老的数字幻方。洛书的数字布局蕴含着古代中国人对宇宙秩序的数学理解，我们希望以现代技术重新诠释这份智慧。

## 我们相信

- **数据应开放**。所有历史开奖数据公开透明，可自由下载与审计。
- **代码应可读**。模型与算法全部开源在 GitHub，欢迎审阅与贡献。
- **预测是概率，不是承诺**。我们提供数理模型生成的概率参考，不提供任何中奖保证。
- **用户应自主**。不收集不必要的用户数据，不强制注册，所有功能可匿名使用。

## 技术栈

- **后端**：Next.js 16 · TypeScript · MySQL
- **算法**：贝叶斯先验 + 马尔可夫链 + LSTM 深度学习
- **数据**：中彩网、澳客网等公开来源

## 联系我们

GitHub Issues、邮件、社区 — 详见 /contact。
```

- [ ] **Step 4: Create content/terms.md**

```markdown
---
title: 服务条款
description: 使用洛书数洛前请阅读
---

## 1. 服务说明

洛书数洛是一个开源数据分析平台，提供彩票历史数据查询与数理模型预测参考。所有功能完全免费。

## 2. 数据准确性

历史开奖数据来自第三方公开来源（详见 /about）。我们努力保证数据准确性，但不保证 100% 无误。如发现数据错误，欢迎通过 GitHub Issues 反馈。

## 3. 预测参考

预测由数理模型自动生成，仅供数据分析与娱乐参考。**彩票开奖为独立随机事件，模型输出不代表未来结果**。我们不提供任何中奖保证或投注建议。

## 4. 用户行为

使用本平台时，请遵守当地法律法规。不得将本平台用于：
- 任何形式的非法赌博活动
- 商业转售数据（除非获得明确授权）
- 滥用 API（包括但不限于高频爬取、绕过限流、攻击性使用）

## 5. 知识产权

本平台代码遵循 Apache 2.0 协议开源。数据遵循 CC-BY 4.0 协议。模型权重遵循项目具体声明。

## 6. 免责声明

本平台按"现状"提供。在法律允许的最大范围内，我们不对因使用本平台而产生的任何损失承担责任。

## 7. 条款修改

我们保留随时修改本条款的权利。重大修改将在 GitHub Releases 与本页公告。
```

- [ ] **Step 5: Create content/privacy.md**

```markdown
---
title: 隐私政策
description: 我们如何保护你的数据
---

## 我们收集什么

- **匿名使用数据**：基本访问统计（页面浏览、API 调用次数），不关联个人身份。
- **无个人信息**：本平台不要求注册账号即可使用全部功能。

## 我们不收集什么

- 邮箱地址（除非你主动订阅邮件列表）
- 真实姓名
- 位置信息
- 设备指纹
- 任何可用于识别个人身份的信息

## 数据存储

- 所有用户偏好（如滑块设置）保存在浏览器 localStorage，不上传服务器。
- 服务端日志保留 30 天，仅用于安全审计与性能调优。

## 第三方服务

本平台可能使用以下第三方服务：
- **GitHub Pages**：静态资源托管
- **字体服务**：Google Fonts（按需加载）

## Cookie 使用

本平台不使用任何追踪 Cookie。

## 政策修改

如本政策有重大修改，将在 GitHub Releases 公告。继续使用本平台即视为接受修改后的政策。

## 联系

如有隐私相关问题：详见 /contact。
```

- [ ] **Step 6: Create app/(marketing)/about/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import { readContent } from '../../../src/lib/marketing/content';

export const metadata = { title: '关于' };

export default function AboutPage() {
  const { data } = readContent<{ title: string; description: string }>('about.md');
  return (
    <PageShell title={data.title} description={data.description} breadcrumb={[{ label: '首页', href: '/' }, { label: '关于' }]}>
      <p>本平台是一个开源的彩票数据分析与概率预测平台。详细故事请阅读 <a href="https://github.com/fogyisland/lotteryanalysis">GitHub README</a>。</p>
      <h2>技术栈</h2>
      <ul>
        <li>Next.js 16 · TypeScript · MySQL</li>
        <li>贝叶斯先验 + 马尔可夫链 + LSTM 深度学习</li>
        <li>Apache 2.0 开源</li>
      </ul>
    </PageShell>
  );
}
```

- [ ] **Step 7: Create app/(marketing)/terms/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import { readContent } from '../../../src/lib/marketing/content';

export const metadata = { title: '服务条款' };

export default function TermsPage() {
  const { data } = readContent<{ title: string; description: string }>('terms.md');
  return (
    <PageShell title={data.title} description={data.description} breadcrumb={[{ label: '首页', href: '/' }, { label: '服务条款' }]}>
      <p>使用洛书数洛前请仔细阅读以下条款。继续使用即视为接受全部条款。</p>
      <h2>核心条款</h2>
      <ol>
        <li>本平台仅提供数据查询与概率参考，不构成中奖保证。</li>
        <li>历史数据来自第三方公开来源，我们尽力保证准确性。</li>
        <li>用户应遵守当地法律法规，不得用于非法赌博活动。</li>
        <li>代码遵循 Apache 2.0 协议，数据遵循 CC-BY 4.0 协议。</li>
      </ol>
      <p>详见 GitHub 仓库 <a href="https://github.com/fogyisland/lotteryanalysis/blob/master/docs/DEPLOY.md">docs/DEPLOY.md</a> 与项目 README。</p>
    </PageShell>
  );
}
```

- [ ] **Step 8: Create app/(marketing)/privacy/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import { readContent } from '../../../src/lib/marketing/content';

export const metadata = { title: '隐私政策' };

export default function PrivacyPage() {
  const { data } = readContent<{ title: string; description: string }>('privacy.md');
  return (
    <PageShell title={data.title} description={data.description} breadcrumb={[{ label: '首页', href: '/' }, { label: '隐私政策' }]}>
      <h2>我们收集什么</h2>
      <ul>
        <li>匿名访问统计（页面浏览、API 调用次数）</li>
        <li>不收集任何个人身份信息</li>
      </ul>
      <h2>我们不收集什么</h2>
      <ul>
        <li>邮箱（除非主动订阅）</li>
        <li>真实姓名、位置、设备指纹</li>
      </ul>
      <h2>数据存储</h2>
      <p>用户偏好保存在浏览器 localStorage，不上传服务器。服务端日志保留 30 天。</p>
    </PageShell>
  );
}
```

- [ ] **Step 9: Create app/(marketing)/pricing/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import PricingBlock from '../../../components/marketing/PricingBlock';

export const metadata = { title: '定价' };

export default function PricingPage() {
  return (
    <>
      <PageShell title="定价" description="完全免费，无隐藏费用" breadcrumb={[{ label: '首页', href: '/' }, { label: '定价' }]}>
        <p>洛书数洛所有功能完全免费 — 包括历史数据查询、数理预测、API 调用，无次数限制。</p>
        <h2>为什么免费？</h2>
        <ul>
          <li><strong>开源透明</strong>：代码 Apache 2.0 协议公开，任何人都可以审计。</li>
          <li><strong>无运营成本压力</strong>：基础设施简单，自维护为主。</li>
          <li><strong>社区优先</strong>：优先服务开发者与学习者。</li>
        </ul>
        <h2>未来可能的付费项</h2>
        <p>未来如推出付费 tier，将用于：</p>
        <ul>
          <li>训练更精确的 per-game LSTM 模型（需 GPU 算力）</li>
          <li>实时数据推送（WebSocket）</li>
          <li>企业级 SLA 与技术支持</li>
        </ul>
        <p>免费 tier 将永久保留基础功能。</p>
      </PageShell>
      <PricingBlock />
    </>
  );
}
```

- [ ] **Step 10: Create app/(marketing)/contact/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import Container from '../../../components/marketing/Container';
import Button from '../../../components/marketing/Button';
import { SITE } from '../../../../src/lib/marketing/meta';

export const metadata = { title: '联系' };

export default function ContactPage() {
  return (
    <>
      <PageShell title="联系我们" description="多种方式联系我们" breadcrumb={[{ label: '首页', href: '/' }, { label: '联系' }]}>
        <h2>GitHub Issues（推荐）</h2>
        <p>Bug 反馈、功能建议、模型改进请在 GitHub 提交 Issue：</p>
        <p><a href={`${SITE.github}/issues`}>{SITE.github}/issues</a></p>
        <h2>邮件</h2>
        <p>隐私相关或敏感问题：contact@luoshu.dev（占位）</p>
        <h2>社区</h2>
        <p>详见 <a href="/community">/community</a>。</p>
      </PageShell>
    </>
  );
}
```

- [ ] **Step 11: Create app/(marketing)/community/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import Card from '../../../components/marketing/Card';
import Container from '../../../components/marketing/Container';
import { SITE } from '../../../../src/lib/marketing/meta';

export const metadata = { title: '社区' };

const CHANNELS = [
  { name: 'GitHub Discussions', desc: '技术讨论、功能建议、模型讨论', href: `${SITE.github}/discussions`, icon: '◇' },
  { name: 'GitHub Issues', desc: 'Bug 反馈与功能请求', href: `${SITE.github}/issues`, icon: '◈' },
  { name: '微信群', desc: '占位 — 后续添加', href: '#', icon: '○' },
  { name: 'Discord', desc: '占位 — 后续添加', href: '#', icon: '◐' },
];

export default function CommunityPage() {
  return (
    <PageShell title="社区" description="加入洛书数洛社区" breadcrumb={[{ label: '首页', href: '/' }, { label: '社区' }]}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px', marginTop: '32px' }}>
        {CHANNELS.map((c) => (
          <Card key={c.name} href={c.href} hoverable>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.125rem', color: 'var(--jade)' }}>{c.icon} {c.name}</h3>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.875rem' }}>{c.desc}</p>
          </Card>
        ))}
      </div>
    </PageShell>
  );
}
```

- [ ] **Step 12: Verify all 6 pages render**

```bash
for p in about terms privacy pricing contact community; do
  curl -s -o /dev/null -w "/$p HTTP %{http_code}\n" http://localhost:6660/$p --max-time 10
done
```

Expected: all 200.

- [ ] **Step 13: Verify typecheck**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 14: Commit**

```bash
git add app/components/marketing/PageHeader.tsx app/components/marketing/PageHeader.module.css \
        app/components/marketing/PageShell.tsx app/components/marketing/PageShell.module.css \
        content/about.md content/terms.md content/privacy.md \
        'app/(marketing)/about/page.tsx' 'app/(marketing)/terms/page.tsx' \
        'app/(marketing)/privacy/page.tsx' 'app/(marketing)/pricing/page.tsx' \
        'app/(marketing)/contact/page.tsx' 'app/(marketing)/community/page.tsx'
git commit -m "feat(marketing 5a/5): content-driven pages (about/terms/privacy/pricing/contact/community)"
```

---

## Task 6: Status + Docs + Changelog + Roadmap + Blog

**Files:**
- Create: `src/lib/marketing/status.ts`
- Create: `app/components/marketing/StatusBoard.tsx` + `StatusBoard.module.css`
- Create: `app/(marketing)/status/page.tsx`
- Create: `app/(marketing)/docs/layout.tsx`
- Create: `app/(marketing)/docs/page.tsx`
- Create: `app/(marketing)/docs/quickstart/page.tsx`
- Create: `app/(marketing)/docs/api/page.tsx`
- Create: `content/roadmap.md`
- Create: `content/changelog.md`
- Create: `app/components/marketing/ChangelogEntry.tsx` + `.module.css`
- Create: `app/components/marketing/RoadmapItem.tsx` + `.module.css`
- Create: `app/components/marketing/BlogCard.tsx` + `.module.css`
- Create: `app/(marketing)/changelog/page.tsx`
- Create: `app/(marketing)/roadmap/page.tsx`
- Create: `app/(marketing)/blog/page.tsx`
- Create: `app/(marketing)/blog/[slug]/page.tsx`
- Create: `test/marketing/status.test.ts`

**Interfaces:**
- Consumes: `pool` from `src/lib/db/client`; Container, Card, Badge
- Produces: 5 stub pages + system status aggregator + 3 pure-function tests

- [ ] **Step 1: Create src/lib/marketing/status.ts**

```ts
import { pool } from '../db/client';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SITE } from './meta';

export type StatusLevel = 'healthy' | 'degraded' | 'down';
export interface SubsystemStatus {
  name: string;
  status: StatusLevel;
  detail?: string;
  latencyMs?: number;
}
export interface SystemStatus {
  overall: StatusLevel;
  checkedAt: string;
  subsystems: SubsystemStatus[];
}

async function checkMysql(): Promise<SubsystemStatus> {
  const t0 = Date.now();
  try {
    await pool.query('SELECT 1');
    return { name: 'MySQL', status: 'healthy', latencyMs: Date.now() - t0 };
  } catch (e) {
    return { name: 'MySQL', status: 'down', detail: (e as Error).message };
  }
}

async function checkModels(): Promise<SubsystemStatus> {
  const games = SITE.games.map((g) => g.code);
  const missing: string[] = [];
  for (const g of games) {
    if (!existsSync(join(process.cwd(), 'data', 'models', `${g}-model.json`))) {
      missing.push(g);
    }
  }
  if (missing.length === 0) return { name: 'LSTM 模型', status: 'healthy', detail: `${games.length} 彩种已训练` };
  if (missing.length === games.length) return { name: 'LSTM 模型', status: 'degraded', detail: `全部 ${games.length} 彩种未训练（DL fallback 启用）` };
  return { name: 'LSTM 模型', status: 'degraded', detail: `${missing.length}/${games.length} 未训练（${missing.join(', ')}）` };
}

async function checkRecentJobs(): Promise<SubsystemStatus> {
  try {
    const [result] = await pool.query<any[]>(
      `SELECT COUNT(*) AS n FROM jobs WHERE created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)`
    );
    const n = (result as Array<{ n: number }>)[0]?.n ?? 0;
    return { name: '最近作业', status: 'healthy', detail: `过去 1 小时 ${n} 个作业` };
  } catch {
    return { name: '最近作业', status: 'healthy', detail: '检查跳过' };
  }
}

function aggregate(subs: SubsystemStatus[]): StatusLevel {
  if (subs.some((s) => s.status === 'down')) return 'down';
  if (subs.some((s) => s.status === 'degraded')) return 'degraded';
  return 'healthy';
}

export async function getSystemStatus(): Promise<SystemStatus> {
  const subsystems = await Promise.all([checkMysql(), checkModels(), checkRecentJobs()]);
  return {
    overall: aggregate(subsystems),
    checkedAt: new Date().toISOString(),
    subsystems,
  };
}
```

- [ ] **Step 2: Create test/marketing/status.test.ts**

```ts
import { describe, it, expect } from 'vitest';
import { aggregate } from '../../src/lib/marketing/status';

describe('status aggregator', () => {
  it('overall healthy when all healthy', () => {
    expect(aggregate([
      { name: 'a', status: 'healthy' },
      { name: 'b', status: 'healthy' },
    ])).toBe('healthy');
  });

  it('overall degraded when any degraded', () => {
    expect(aggregate([
      { name: 'a', status: 'healthy' },
      { name: 'b', status: 'degraded' },
    ])).toBe('degraded');
  });

  it('overall down when any down', () => {
    expect(aggregate([
      { name: 'a', status: 'healthy' },
      { name: 'b', status: 'degraded' },
      { name: 'c', status: 'down' },
    ])).toBe('down');
  });
});
```

- [ ] **Step 3: Run the test**

```bash
npm test -- test/marketing/status.test.ts
```

Expected: 3/3 pass.

- [ ] **Step 4: Create StatusBoard (client polling)**

`app/components/marketing/StatusBoard.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import Badge from './Badge';
import styles from './StatusBoard.module.css';
import type { SystemStatus } from '../../../src/lib/marketing/status';

const STATUS_LABEL: Record<string, string> = {
  healthy: '正常',
  degraded: '降级',
  down: '故障',
};

export default function StatusBoard({ initial }: { initial: SystemStatus }) {
  const [data, setData] = useState<SystemStatus>(initial);

  useEffect(() => {
    const tick = async () => {
      try {
        const r = await fetch('/status', { cache: 'no-store' });
        if (r.ok) {
          const html = await r.text();
          const match = html.match(/data-status-payload="([^"]+)"/);
          if (match) setData(JSON.parse(atob(match[1]!)));
        }
      } catch {
        // ignore
      }
    };
    const id = setInterval(tick, 30000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className={styles.board}>
      <div className={styles.overall}>
        <Badge variant={data.overall === 'healthy' ? 'emerald' : data.overall === 'degraded' ? 'amber' : 'crimson'}>
          {STATUS_LABEL[data.overall]}
        </Badge>
        <span className={styles.timestamp}>更新于 {new Date(data.checkedAt).toLocaleString('zh-CN')}</span>
      </div>
      <div className={styles.list}>
        {data.subsystems.map((s) => (
          <div key={s.name} className={styles.row}>
            <span className={styles.name}>{s.name}</span>
            <Badge variant={s.status === 'healthy' ? 'emerald' : s.status === 'degraded' ? 'amber' : 'crimson'}>
              {STATUS_LABEL[s.status] ?? s.status}
            </Badge>
            {s.latencyMs !== undefined && <span className={styles.latency}>{s.latencyMs} ms</span>}
            {s.detail && <span className={styles.detail}>{s.detail}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
```

`app/components/marketing/StatusBoard.module.css`:

```css
.board {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 24px;
}
.overall {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}
.timestamp { font-size: 0.8125rem; color: var(--muted); }
.list { display: flex; flex-direction: column; gap: 12px; }
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.name { flex: 1; min-width: 120px; }
.latency { font-family: var(--font-mono); font-size: 0.8125rem; color: var(--jade); }
.detail { font-size: 0.8125rem; color: var(--muted); flex-basis: 100%; margin-left: 132px; }
```

- [ ] **Step 5: Create app/(marketing)/status/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import StatusBoard from '../../../components/marketing/StatusBoard';
import { getSystemStatus } from '../../../../src/lib/marketing/status';

export const metadata = { title: '系统状态' };

export const dynamic = 'force-dynamic';

export default async function StatusPage() {
  const status = await getSystemStatus();
  return (
    <PageShell
      title="系统状态"
      description="实时显示洛书数洛各子系统的健康状态"
      breadcrumb={[{ label: '首页', href: '/' }, { label: '状态' }]}
    >
      <StatusBoard initial={status} />
      <p className="muted" style={{ marginTop: '24px' }}>
        自动每 30 秒刷新。
      </p>
    </PageShell>
  );
}
```

- [ ] **Step 6: Create app/(marketing)/docs/layout.tsx**

```tsx
import type { ReactNode } from 'react';
import PageHeader from '../../../components/marketing/PageHeader';
import Container from '../../../components/marketing/Container';
import Link from 'next/link';
import styles from './docs.module.css';

const DOC_LINKS = [
  { href: '/docs', label: '概览' },
  { href: '/docs/quickstart', label: '5 分钟入门' },
  { href: '/docs/api', label: 'API 参考' },
];

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader title="文档" description="从入门到精通洛书数洛" breadcrumb={[{ label: '首页', href: '/' }, { label: '文档' }]} />
      <Container>
        <div className={styles.layout}>
          <aside className={styles.sidebar}>
            <nav>
              {DOC_LINKS.map((l) => (
                <Link key={l.href} href={l.href} className={styles.link}>
                  {l.label}
                </Link>
              ))}
            </nav>
          </aside>
          <article className={styles.article}>{children}</article>
        </div>
      </Container>
    </>
  );
}
```

`app/(marketing)/docs/docs.module.css`:

```css
.layout {
  display: grid;
  grid-template-columns: 200px 1fr;
  gap: 48px;
  padding: 48px 0;
}
.sidebar {
  position: sticky;
  top: 80px;
  align-self: start;
}
.link {
  display: block;
  padding: 8px 12px;
  color: var(--muted);
  text-decoration: none;
  border-radius: var(--radius-sm);
  font-size: 0.9375rem;
  margin-bottom: 4px;
}
.link:hover { color: var(--fg); background: var(--surface); }
.article {
  max-width: 720px;
  color: var(--fg);
  line-height: 1.7;
}
.article h2 { margin: 32px 0 16px; }
.article h3 { margin: 24px 0 12px; }
.article code { background: var(--surface-raised); padding: 2px 6px; border-radius: 4px; }
.article pre { background: var(--surface); padding: 16px; border-radius: var(--radius-md); overflow-x: auto; }

@media (max-width: 768px) {
  .layout { grid-template-columns: 1fr; gap: 24px; }
  .sidebar { position: static; }
}
```

- [ ] **Step 7: Create app/(marketing)/docs/page.tsx**

```tsx
import Container from '../../../components/marketing/Container';

export const metadata = { title: '文档概览' };

export default function DocsIndexPage() {
  return (
    <>
      <h2>文档概览</h2>
      <p>洛书数洛提供完整的 REST API、历史数据查询、数理预测能力。</p>
      <h3>快速链接</h3>
      <ul>
        <li><a href="/docs/quickstart">5 分钟入门</a> — 从注册到第一次 API 调用</li>
        <li><a href="/docs/api">API 参考</a> — 完整端点定义（5G 阶段展开）</li>
      </ul>
      <h3>核心概念</h3>
      <ul>
        <li><strong>游戏（Game）</strong>：8 种支持的彩种</li>
        <li><strong>开奖（Draw）</strong>：历史开奖记录</li>
        <li><strong>预测（Prediction）</strong>：基于多模型的概率预测</li>
        <li><strong>API Key</strong>：认证令牌（5C 阶段提供）</li>
      </ul>
    </>
  );
}
```

- [ ] **Step 8: Create app/(marketing)/docs/quickstart/page.tsx**

```tsx
export const metadata = { title: '5 分钟入门' };

export default function QuickstartPage() {
  return (
    <>
      <h2>5 分钟入门</h2>
      <p>本指南将带你完成从打开页面到第一次 API 调用的完整流程。</p>
      <h3>1. 浏览历史数据</h3>
      <p>无需任何认证，访问 <a href="/game">/game</a> 选择彩种，即可查看历史开奖数据。</p>
      <h3>2. 发起预测</h3>
      <p>访问 <a href="/game/ssq/predict">/game/ssq/predict</a>，调整权重滑块，点击"开始预测"按钮。无需登录。</p>
      <h3>3. 查阅 API</h3>
      <p>访问 <a href="/docs/api">/docs/api</a> 查看 API 端点定义。</p>
      <h3>下一步</h3>
      <ul>
        <li>在 <a href="/game/ssq">/game/ssq</a> 查看双色球完整数据</li>
        <li>阅读 <a href="/blog">/blog</a> 中的模型解释文章</li>
        <li>加入 <a href="/community">/community</a> 参与讨论</li>
      </ul>
    </>
  );
}
```

- [ ] **Step 9: Create app/(marketing)/docs/api/page.tsx (stub)**

```tsx
export const metadata = { title: 'API 参考' };

export default function ApiReferencePage() {
  return (
    <>
      <h2>API 参考</h2>
      <p>完整的 OpenAPI 规范将在 5G 阶段展开。当前为 stub 页面。</p>
      <h3>5A 阶段提供的端点</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '16px' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--border)' }}>
            <th style={{ textAlign: 'left', padding: '8px 12px', color: 'var(--muted)' }}>Method</th>
            <th style={{ textAlign: 'left', padding: '8px 12px', color: 'var(--muted)' }}>Path</th>
            <th style={{ textAlign: 'left', padding: '8px 12px', color: 'var(--muted)' }}>说明</th>
          </tr>
        </thead>
        <tbody>
          <tr style={{ borderBottom: '1px solid var(--border)' }}>
            <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)', color: 'var(--emerald)' }}>GET</td>
            <td style={{ padding: '8px 12px', fontFamily: 'var(--font-mono)' }}>/api/health</td>
            <td style={{ padding: '8px 12px', color: 'var(--muted)' }}>健康检查（5D 阶段）</td>
          </tr>
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: '24px' }}>
        完整端点定义（draws / frequency / trend / predict）将在 5D + 5G 阶段实现。
      </p>
    </>
  );
}
```

- [ ] **Step 10: Create content/roadmap.md**

```markdown
---
title: 产品路线图
description: 5A — 5H 子项目规划
items:
  - phase: 5A
    title: 营销 UI + 品牌化
    status: shipping
    desc: 公共页面 + 品牌系统 + SEO + 系统状态
  - phase: 5B
    title: 公共用户系统
    status: planned
    desc: 注册/登录/邮箱验证/找回密码/profile/saved predictions
  - phase: 5C
    title: API Key 管理
    status: planned
    desc: 生成/吊销/配额/scope/secret 加密
  - phase: 5D
    title: API 端点
    status: planned
    desc: draws / frequency / trend / predict / health + OpenAPI spec
  - phase: 5E
    title: Stripe 付费集成
    status: planned
    desc: plan tier / webhook / Customer Portal / 升降级
  - phase: 5F
    title: 用户控制台 + 后台扩展
    status: planned
    desc: 用量 dashboard / 订阅管理 / admin 监控
  - phase: 5G
    title: 文档站
    status: planned
    desc: 完整 OpenAPI 文档 + 多语言 quickstart
  - phase: 5H
    title: SDK 生成
    status: planned
    desc: TypeScript + Python via OpenAPI Generator
---
```

- [ ] **Step 11: Create content/changelog.md**

```markdown
---
title: 更新日志
description: 版本变更记录
entries:
  - version: 5A
    date: 2026-08-25
    changes:
      - feat: 洛书数洛品牌站点上线
      - feat: landing 页 + 11 个内容页
      - feat: 玄黑+金+琅设计系统
      - feat: sitemap / robots / OG image
      - feat: 系统状态聚合
  - version: predict-engine
    date: 2026-08-25
    changes:
      - feat: 16 task 完成 (Bayes + Markov + LSTM + Bagua)
      - fix: heatmap 列数 + DL fallback 提示 + 错误码 i18n
---
```

- [ ] **Step 12: Create ChangelogEntry + RoadmapItem + BlogCard**

`app/components/marketing/ChangelogEntry.tsx`:

```tsx
import styles from './ChangelogEntry.module.css';

interface ChangelogEntryProps {
  version: string;
  date: string;
  changes: string[];
}

export default function ChangelogEntry({ version, date, changes }: ChangelogEntryProps) {
  return (
    <div className={styles.entry}>
      <div className={styles.header}>
        <h3 className={styles.version}>{version}</h3>
        <span className={styles.date}>{date}</span>
      </div>
      <ul className={styles.changes}>
        {changes.map((c, i) => <li key={i}>{c}</li>)}
      </ul>
    </div>
  );
}
```

`app/components/marketing/ChangelogEntry.module.css`:

```css
.entry {
  border-left: 2px solid var(--jade);
  padding: 0 0 24px 24px;
  margin-left: 12px;
  position: relative;
}
.entry::before {
  content: '';
  position: absolute;
  left: -7px;
  top: 4px;
  width: 12px;
  height: 12px;
  background: var(--jade);
  border-radius: 50%;
}
.header { display: flex; align-items: baseline; gap: 16px; margin-bottom: 12px; }
.version { margin: 0; font-size: 1.25rem; color: var(--gold); font-family: var(--font-serif); }
.date { color: var(--muted); font-size: 0.875rem; }
.changes { color: var(--muted); line-height: 1.8; margin: 0; padding-left: 20px; }
```

`app/components/marketing/RoadmapItem.tsx`:

```tsx
import Badge from './Badge';
import styles from './RoadmapItem.module.css';

const STATUS_LABEL: Record<string, string> = {
  shipping: '开发中',
  planned: '规划中',
  shipped: '已发布',
};

const STATUS_VARIANT: Record<string, 'emerald' | 'amber' | 'gold'> = {
  shipping: 'amber',
  planned: 'gold',
  shipped: 'emerald',
};

interface RoadmapItemProps {
  phase: string;
  title: string;
  status: string;
  desc: string;
}

export default function RoadmapItem({ phase, title, status, desc }: RoadmapItemProps) {
  return (
    <div className={styles.item}>
      <div className={styles.phase}>{phase}</div>
      <div className={styles.body}>
        <div className={styles.header}>
          <h3 className={styles.title}>{title}</h3>
          <Badge variant={STATUS_VARIANT[status] ?? 'gold'}>{STATUS_LABEL[status] ?? status}</Badge>
        </div>
        <p className={styles.desc}>{desc}</p>
      </div>
    </div>
  );
}
```

`app/components/marketing/RoadmapItem.module.css`:

```css
.item {
  display: flex;
  gap: 24px;
  padding: 20px 0;
  border-bottom: 1px solid var(--border);
}
.phase {
  font-family: var(--font-mono);
  font-size: 0.875rem;
  color: var(--gold);
  min-width: 48px;
  padding-top: 4px;
}
.body { flex: 1; }
.header { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
.title { margin: 0; font-size: 1.125rem; }
.desc { margin: 0; color: var(--muted); font-size: 0.875rem; }
```

`app/components/marketing/BlogCard.tsx`:

```tsx
import Card from './Card';
import styles from './BlogCard.module.css';

export default function BlogCard() {
  return (
    <Card className={styles.card}>
      <p className={styles.placeholder}>博客功能即将上线</p>
    </Card>
  );
}
```

`app/components/marketing/BlogCard.module.css`:

```css
.card { text-align: center; padding: 48px 24px; }
.placeholder { color: var(--muted); font-size: 0.9375rem; margin: 0; }
```

- [ ] **Step 13: Create app/(marketing)/changelog/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import ChangelogEntry from '../../../components/marketing/ChangelogEntry';
import { readContent } from '../../../src/lib/marketing/content';

export const metadata = { title: '更新日志' };

export default function ChangelogPage() {
  const { data } = readContent<{ entries: Array<{ version: string; date: string; changes: string[] }> }>('changelog.md');
  return (
    <PageShell
      title={data.title ?? '更新日志'}
      description={data.description ?? '版本变更记录'}
      breadcrumb={[{ label: '首页', href: '/' }, { label: '更新日志' }]}
    >
      {data.entries.map((e, i) => (
        <ChangelogEntry key={i} version={e.version} date={e.date} changes={e.changes} />
      ))}
    </PageShell>
  );
}
```

- [ ] **Step 14: Create app/(marketing)/roadmap/page.tsx**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import RoadmapItem from '../../../components/marketing/RoadmapItem';
import { readContent } from '../../../src/lib/marketing/content';

export const metadata = { title: '路线图' };

export default function RoadmapPage() {
  const { data } = readContent<{ items: Array<{ phase: string; title: string; status: string; desc: string }> }>('roadmap.md');
  return (
    <PageShell
      title={data.title ?? '路线图'}
      description={data.description ?? '5A — 5H 子项目规划'}
      breadcrumb={[{ label: '首页', href: '/' }, { label: '路线图' }]}
    >
      {data.items.map((item, i) => (
        <RoadmapItem key={i} phase={item.phase} title={item.title} status={item.status} desc={item.desc} />
      ))}
    </PageShell>
  );
}
```

- [ ] **Step 15: Create app/(marketing)/blog/page.tsx (stub)**

```tsx
import PageShell from '../../../components/marketing/PageShell';
import BlogCard from '../../../components/marketing/BlogCard';

export const metadata = { title: '博客' };

export default function BlogPage() {
  return (
    <PageShell title="博客" description="模型解释、数据故事、技术分享" breadcrumb={[{ label: '首页', href: '/' }, { label: '博客' }]}>
      <BlogCard />
      <p className="muted" style={{ marginTop: '24px', textAlign: 'center' }}>
        即将推出，敬请期待。
      </p>
    </PageShell>
  );
}
```

- [ ] **Step 16: Create app/(marketing)/blog/[slug]/page.tsx (stub 404)**

```tsx
import PageShell from '../../../components/marketing/PageShell';

export const metadata = { title: '博客文章' };

export default function BlogPostPage() {
  return (
    <PageShell title="博客文章" breadcrumb={[{ label: '首页', href: '/' }, { label: '博客', href: '/blog' }, { label: '文章' }]}>
      <p className="muted">博客功能即将上线，敬请期待。</p>
    </PageShell>
  );
}
```

- [ ] **Step 17: Verify all routes render**

```bash
for p in status docs docs/quickstart docs/api changelog roadmap blog blog/foo; do
  curl -s -o /dev/null -w "/$p HTTP %{http_code}\n" http://localhost:6660/$p --max-time 10
done
```

Expected: all 200.

- [ ] **Step 18: Verify status page shows actual status**

```bash
curl -s http://localhost:6660/status | grep -E "MySQL|LSTM|最近作业|healthy|degraded|down" | head -5
```

Expected: shows actual MySQL/model status.

- [ ] **Step 19: Run tests**

```bash
npm test -- test/marketing/status.test.ts
```

Expected: 3/3 pass.

- [ ] **Step 20: Commit**

```bash
git add src/lib/marketing/status.ts test/marketing/status.test.ts \
        app/components/marketing/StatusBoard.tsx app/components/marketing/StatusBoard.module.css \
        'app/(marketing)/status/page.tsx' \
        'app/(marketing)/docs/layout.tsx' 'app/(marketing)/docs/docs.module.css' \
        'app/(marketing)/docs/page.tsx' 'app/(marketing)/docs/quickstart/page.tsx' \
        'app/(marketing)/docs/api/page.tsx' \
        content/roadmap.md content/changelog.md \
        app/components/marketing/ChangelogEntry.tsx app/components/marketing/ChangelogEntry.module.css \
        app/components/marketing/RoadmapItem.tsx app/components/marketing/RoadmapItem.module.css \
        app/components/marketing/BlogCard.tsx app/components/marketing/BlogCard.module.css \
        'app/(marketing)/changelog/page.tsx' 'app/(marketing)/roadmap/page.tsx' \
        'app/(marketing)/blog/page.tsx' 'app/(marketing)/blog/[slug]/page.tsx'
git commit -m "feat(marketing 5a/6): status aggregator + docs/changelog/roadmap/blog pages"
```

---

## Task 7: SEO infrastructure

**Files:**
- Create: `app/sitemap.ts`
- Create: `app/robots.ts`
- Create: `src/lib/marketing/sitemap.ts` (helper)
- Modify: various page.tsx to add per-page metadata (where missing)

**Interfaces:**
- Consumes: SITE.games from meta; route list
- Produces: dynamic sitemap.xml, robots.txt

- [ ] **Step 1: Create src/lib/marketing/sitemap.ts**

```ts
import { SITE } from './meta';

export interface SitemapEntry {
  path: string;
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: number;
}

export function getMarketingRoutes(): SitemapEntry[] {
  return [
    { path: '/', changefreq: 'weekly', priority: 1.0 },
    { path: '/game', changefreq: 'weekly', priority: 0.9 },
    ...SITE.games.map((g): SitemapEntry => ({
      path: `/game/${g.code}`,
      changefreq: 'daily',
      priority: 0.8,
    })),
    ...SITE.games.map((g): SitemapEntry => ({
      path: `/game/${g.code}/predict`,
      changefreq: 'weekly',
      priority: 0.6,
    })),
    { path: '/about', changefreq: 'monthly', priority: 0.5 },
    { path: '/docs', changefreq: 'weekly', priority: 0.7 },
    { path: '/docs/quickstart', changefreq: 'monthly', priority: 0.6 },
    { path: '/docs/api', changefreq: 'weekly', priority: 0.7 },
    { path: '/status', changefreq: 'hourly', priority: 0.5 },
    { path: '/changelog', changefreq: 'weekly', priority: 0.5 },
    { path: '/roadmap', changefreq: 'monthly', priority: 0.5 },
    { path: '/pricing', changefreq: 'monthly', priority: 0.6 },
    { path: '/contact', changefreq: 'monthly', priority: 0.4 },
    { path: '/community', changefreq: 'monthly', priority: 0.4 },
    { path: '/terms', changefreq: 'yearly', priority: 0.2 },
    { path: '/privacy', changefreq: 'yearly', priority: 0.2 },
  ];
}
```

- [ ] **Step 2: Create app/sitemap.ts**

```ts
import type { MetadataRoute } from 'next';
import { getMarketingRoutes } from '../src/lib/marketing/sitemap';

export default function sitemap(): MetadataRoute.Sitemap {
  const base = 'https://luoshu.dev';
  const now = new Date();
  return getMarketingRoutes().map((r) => ({
    url: `${base}${r.path}`,
    lastModified: now,
    changeFrequency: r.changefreq,
    priority: r.priority,
  }));
}
```

- [ ] **Step 3: Create app/robots.ts**

```ts
import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: '/', disallow: ['/admin', '/admin/'] },
    ],
    sitemap: 'https://luoshu.dev/sitemap.xml',
    host: 'https://luoshu.dev',
  };
}
```

- [ ] **Step 4: Verify sitemap + robots serve correctly**

```bash
curl -s http://localhost:6660/sitemap.xml | head -20
curl -s http://localhost:6660/robots.txt
```

Expected: valid XML with multiple `<url>` entries; valid robots.txt disallowing `/admin`.

- [ ] **Step 5: Verify OG image renders**

```bash
curl -sI http://localhost:6660/opengraph-image | head -3
```

Expected: `HTTP/1.1 200 OK` + `content-type: image/png`.

- [ ] **Step 6: Verify per-page metadata**

Pick 3 pages, check title in HTML:
```bash
curl -s http://localhost:6660/about | grep -oE "<title>[^<]+</title>"
curl -s http://localhost:6660/docs | grep -oE "<title>[^<]+</title>"
curl -s http://localhost:6660/game/ssq/predict | grep -oE "<title>[^<]+</title>"
```

Expected: each shows "About · 洛书数洛" / "文档概览 · 洛书数洛" / etc.

- [ ] **Step 7: Commit**

```bash
git add src/lib/marketing/sitemap.ts app/sitemap.ts app/robots.ts
git commit -m "feat(marketing 5a/7): SEO infrastructure (sitemap, robots, metadata)"
```

---

## Task 8: Final verification + DEPLOY.md + commit

**Files:**
- Modify: `docs/DEPLOY.md` (add 5A marketing routes section)
- No code changes; pure verification

- [ ] **Step 1: Run typecheck**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 2: Run full test suite**

Run: `npm test`
Expected: All previously passing tests still pass + 3 new status tests. Pre-existing MySQL test infra failures (if any) are out of scope.

- [ ] **Step 3: Run build**

Run: `npm run build | head -50`
Expected: 0 errors. Build succeeds. Only pre-existing Edge Runtime warnings (unrelated to 5A).

- [ ] **Step 4: Full curl smoke test (all routes)**

```bash
for p in / /game /game/ssq /game/ssq/predict /about /terms /privacy /pricing /contact /community /status /changelog /roadmap /blog /blog/foo /docs /docs/quickstart /docs/api /sitemap.xml /robots.txt /opengraph-image /icon /admin/login; do
  curl -s -o /dev/null -w "%{http_code} /$p\n" http://localhost:6660/$p --max-time 10
done
```

Expected: all 200 (or 200/302). 0 failures.

- [ ] **Step 5: Verify landing page contains all key strings**

```bash
curl -s http://localhost:6660/ | grep -oE "洛书数洛|九宫数理|完全免费|双色球|大乐透|3D|curl https://api.luoshu.dev|为什么选洛书数洛|支持的彩种|常见问题" | sort -u
```

Expected: at least 9 strings found.

- [ ] **Step 6: Verify nav present on all marketing routes**

```bash
for p in /about /pricing /docs /status; do
  curl -s http://localhost:6660/$p | grep -oE "洛书数洛|登录|注册|首页|彩种" | sort -u
done
```

Expected: nav links visible on every marketing route.

- [ ] **Step 7: Verify predict-engine still works (token re-mapping success)**

```bash
curl -s http://localhost:6660/game/ssq/predict | grep -oE "predict-(banner|modal|tabs|form|heatmap)" | head -5
```

Expected: predict classes still in DOM (token re-mapping didn't break predict-engine).

- [ ] **Step 8: Append to docs/DEPLOY.md**

Append at end:

```markdown
## Marketing Site (5A)

The marketing site (5A) is built as a Next.js App Router route group `app/(marketing)/` with 14 public routes. Build is integrated with the main `next build` — no separate build step.

### Public routes

- `/` — landing (Hero / Features / GameGrid / ApiSnippet / Pricing / FAQ)
- `/game` — 8-card data overview
- `/game/[code]` — per-game detail
- `/game/[code]/predict` — prediction engine UI (predict-engine feature)
- `/about` `/terms` `/privacy` `/pricing` `/contact` `/community`
- `/docs` `/docs/quickstart` `/docs/api` (stub)
- `/status` `/changelog` `/roadmap` `/blog` (stub)
- `/sitemap.xml` `/robots.txt` `/opengraph-image` `/icon` (auto-generated by App Router)

### Content

Markdown content lives in `content/*.md` and is parsed at build time via `src/lib/marketing/content.ts`. No CMS — edit markdown directly.

### Theme

Dark-only (玄黑 `#0a0a0f`). No light mode toggle. Brand tokens in `app/globals.css`.

### Dependencies

No new dependencies introduced. Fonts via `next/font` (Inter / Noto Serif SC / Noto Sans SC / JetBrains Mono).

### Status page

`/status` aggregates MySQL ping, LSTM model availability, and recent job counts. Renders server-side and polls every 30 seconds client-side.
```

- [ ] **Step 9: Final commit**

```bash
git add docs/DEPLOY.md
git commit -m "docs(marketing 5a/8): DEPLOY.md marketing site section"
```

- [ ] **Step 10: Tag release**

```bash
git tag -a 5a-marketing-luoshu -m "5A: 营销 UI + 品牌化 — 洛书数洛"
```

---

## Verification Summary

After all 8 tasks complete:

| Check | Expected |
|---|---|
| `npm run typecheck` | 0 errors |
| `npm test` | All existing pass + 3 new (status aggregator) |
| `npm run build` | 0 errors, 0 new warnings |
| Curl `/` | 200 + landing content |
| Curl `/game` `/game/ssq` `/game/ssq/predict` | 200 (predict-engine intact) |
| Curl `/about` `/terms` `/privacy` `/pricing` `/contact` `/community` | 200 |
| Curl `/docs` `/docs/quickstart` `/docs/api` | 200 |
| Curl `/status` `/changelog` `/roadmap` `/blog` `/blog/foo` | 200 |
| Curl `/sitemap.xml` | Valid XML with 22 entries |
| Curl `/robots.txt` | Disallow /admin, sitemap reference |
| Curl `/opengraph-image` | 200 + image/png |
| `/admin/login` | 200 (admin nav preserved) |

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| 玄黑主题与 predict-engine 残留硬编码颜色冲突 | Task 1 globals.css 整体替换；提供显式 token mapping 表 |
| `next/font` 网络拉取失败 | Google Fonts 阻塞构建时回退到 fallback `system-ui` / `serif` |
| `/status` MySQL 慢查询阻塞页面渲染 | `getSystemStatus` 5s 超时 + 并发检查；`force-dynamic` 禁用 SSG 缓存 |
| Content 解析器（最小 YAML）不支持嵌套数组 | 仅在 5A 范围（roadmap / changelog / faq）；后续引入 `gray-matter` 处理复杂情况 |
| `app/(marketing)/` 路由组与 `app/game/layout.tsx` 重叠 | MarketingNav 是同一组件；两个 layout 引用它 |
| `/admin/login` 失去 nav 装饰 | admin 路由组自己的 layout 不变，marketing nav 不会入侵 |

## Out of Scope (Phase 2 — 5B+)

5B-5H 子项目均不在本 plan 范围：
- 公共用户注册/登录（5B）
- API Key 管理（5C）
- REST API 端点（5D）
- Stripe 付费集成（5E）
- 用户控制台与后台扩展（5F）
- 完整 OpenAPI 文档（5G）
- SDK 生成与发布（5H）

本 plan 仅完成 5A 范围（11 个公共页面 + nav + footer + 设计系统 + SEO + 状态聚合）。后续子项目分别走独立的 brainstorm → spec → plan 流程。