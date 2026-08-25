# 5A 营销 UI + 品牌化 — 洛书数洛

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:writing-plans to convert this spec into an implementation plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将当前"中国彩票历史数据"数据展示站点改造为商业氛围品牌站点"洛书数洛"，锁定品牌系统（名称/色调/语言/字体/调性），交付完整公共页面骨架（landing + 法务 + 状态 + 文档 stub + 商务套件），作为 5B-5H 子项目的视觉基础。

**Architecture:** 路由分组 `(marketing)` 隔离公共 UI 与数据/后台；globals.css 整体改写为玄黑+金+琅 token 系统；新增 `app/components/marketing/` 设计系统组件 + `content/*.md` 内容文件 + `src/lib/marketing/` SEO/状态聚合层。Landing 页用 RSC + Client Island 模式（Hero/FAQ accordion 是 client，其余 SSR）。

**Tech Stack:** Next.js 16.3.0 (App Router) · TypeScript · MySQL (mysql2) · 玄黑+金+琅 design tokens · 思源宋体/Inter/JetBrains Mono · 无第三方 UI 库（自建设计系统，避免与现有 predict-engine UI 冲突）

## Global Constraints

- 品牌名严格使用"洛书数洛"（中文）；英文 API 层用 "Luòshū" 或 "Luoshū"
- 主色板锁定：玄 `#0a0a0f` + 琅 `#5fb8d4` + 金 `#d4af37` + 朱 `#c1272d` + 翠 `#5acf8e` + 琥 `#f0b04a`
- 中文字体：思源宋体（serif，标题/品牌名）+ 思源黑体（sans，UI 正文）
- 英文字体：Inter Variable（UI）+ JetBrains Mono（代码）
- 语言策略：UI 文案中文；API 端点/错误码英文；不引入 i18n 框架
- 不使用第三方 UI 库（不引入 MUI/Chakra/Ant Design）。自建设计系统。
- 所有现有路由（`/game/*`、`/admin/*`、`/game/[code]/predict`）保持功能不变
- 不修改 MySQL schema；不引入新依赖（除可选 `gray-matter` 解析 content/*.md frontmatter）
- `noUncheckedIndexedAccess: true` — 索引访问后必加 `!`
- 严格遵循 Next.js 16 App Router 约定（server component 默认；client component 显式 `'use client'`）

---

## 1. Goals

- 把当前"中国彩票历史数据"站点改造为"洛书数洛"商业氛围品牌站点
- 锁定品牌系统（名称/色调/语言/字体/调性），作为 5B-5H 的视觉基础
- 交付完整公共页面骨架（landing + 法务 + 状态 + 文档 stub + 商务套件）
- 提供 SEO 基础设施（sitemap.xml / robots.txt / OG image / metadata）
- 提供系统状态聚合（`/status` 显示 MySQL/model/collect 健康）
- 维护成本可控：内容尽量来自 `content/*.md`，少量硬编码

## 2. Non-Goals (5A 明确不做)

- 公共用户注册/登录（5B）
- API key 生成/吊销/配额（5C）
- 真实 REST API 端点（5D）
- Stripe 付费/订阅/webhook（5E）
- 用户控制台/admin 扩展（5F）
- 完整 OpenAPI 文档（5G — 5A 仅 stub）
- SDK 生成与发布（5H）
- 真实博客文章内容（5A 仅 stub）
- 真实 changelog 自动生成（5A 手动维护 markdown）
- i18n 国际化框架
- 邮件订阅、Newsletter、推送通知
- 社交分享深度优化（5A 仅 OG image 基础）

## 3. 品牌系统

### 3.1 名称 & Slogan

- **主名（中文）**：洛书数洛
- **拼音**：Luòshū Shùluò
- **英文别名**：Luòshū
- **域名占位**：`luoshu.dev` / `luoshu.cn` / 数洛.中国（5A 不实施注册）
- **Slogan（中文）**：九宫数理，洛书之美
- **Tagline（英文）**：Lottery intelligence, classical math
- **副标语**：开源彩票数据 + 数理预测，REST API + Web 控制台

### 3.2 色板

```
背景层：
  --bg              #0a0a0f   玄（page bg）
  --surface         #14141c   卡片
  --surface-raised  #1f1f25   raised（hover/表头）

文字层：
  --fg              #e8e8ed   主文字
  --muted           #8a8a92   次文字
  --dim             #5a5a64   弱化文字

强调色：
  --jade            #5fb8d4   琅（主 CTA / 链接）
  --gold            #d4af37   金（标签 / 奖章）
  --crimson         #c1272d   朱（错误 / 删除）
  --emerald         #5acf8e   翠（成功 / healthy）
  --amber           #f0b04a   琥（pending / warn）

边框 & 阴影：
  --border          #1f1f25
  --border-strong   #2a2a35
  --shadow-card     0 4px 16px rgba(0,0,0,0.4)
  --shadow-hover    0 8px 24px rgba(0,0,0,0.6)
```

**品牌色对比度**：所有 fg/muted/dim 在 bg 上对比度 ≥ WCAG AA（4.5:1 / 3:1）。

### 3.3 字体

```css
--font-serif: 'Noto Serif CJK SC', 'Source Han Serif SC', 'STSong', serif;
--font-sans:  'Inter', 'Noto Sans CJK SC', system-ui, -apple-system, sans-serif;
--font-mono:  'JetBrains Mono', ui-monospace, 'SF Mono', monospace;
```

- Logo "洛书数洛"：`--font-serif` weight 700，字距 +0.05em，颜色 `--gold`
- 标题（H1/H2/H3）：`--font-serif`（中文部分）；`--font-sans`（英文/数字部分）
- 正文/UI：`--font-sans`
- 代码/数据：`--font-mono`

### 3.4 Logo & Favicon

- **Logo（SVG）**：洛书九宫图案 + "洛书数洛" 中文 + "Luòshū" 拼音
  - 九宫格 SVG（3×3 网格，洛书顺序：4 9 2 / 3 5 7 / 8 1 6）
  - 配色：玄背景 + 琅/金线条 + 朱点缀
  - 单色版本（用于 favicon）和全彩版本（用于 hero）
- **Favicon**：`app/icon.tsx`（Next.js 16 dynamic icon）→ SVG 渲染洛书九宫
- **OG image**：`app/opengraph-image.tsx` → 1280×640，玄背景 + Logo + tagline

### 3.5 文案调性

- 中文为主，神秘/数术/古雅，但用现代 UI 呈现
- 英文 API 层保持简洁、技术化
- **必须避免**："中奖保证"、"稳赚不赔"、"高胜率"、"破解"、"内幕"、"秘籍"
- **推荐用词**："概率分析"、"历史数据"、"统计模型"、"开源"、"仅供参考"

## 4. 信息架构

### 4.1 路由总览

```
公共（marketing 路由组）：
  /                  landing（重写 — 原 8 彩种数据总览移至 /game）
  /game              8 彩种数据总览（原 / 内容）
  /game/[code]       单彩种详情（保留）
  /game/[code]/predict  预测（保留，predict-engine）
  /game/[code]/numbers  历史数据（保留）
  /about             关于洛书数洛
  /docs              文档首页（OpenAPI stub + quickstart）
  /docs/quickstart   5 分钟入门
  /docs/api          OpenAPI 自动渲染（5A stub — 显示"5G 展开"）
  /status            系统状态（MySQL / model / collect 健康）
  /changelog         更新日志（手动维护 markdown）
  /roadmap           产品路线图（手动 markdown）
  /pricing           完全免费说明 + 未来计划
  /contact           联系方式 + 反馈表单
  /community         社区入口（GitHub / 微信 / Discord 占位）
  /blog              博客列表（stub，无文章）
  /blog/[slug]       博客文章（stub，无文章）
  /terms             服务条款
  /privacy           隐私政策

管理（authed，不在 public nav 暴露）：
  /admin/login       admin 登录（保留）
  /admin/dashboard   admin 后台（保留）
  /admin/...         其他 admin 路由（保留）
```

### 4.2 Navigation 结构

**Public Nav（未登录态）**：
```
[洛书数洛 logo]  首页  彩种  预测  文档  状态  定价  联系    [登录] [注册]
```

**Public Nav（已登录态 — 5A stub；5B 实装）**：
```
[洛书数洛 logo]  首页  彩种  预测  文档  状态  定价  联系    [控制台 ▼] [账号 ▼]
```

**Footer**：
```
产品   首页 / 彩种 / 预测 / 文档 / 状态 / 路线图
资源   GitHub / 更新日志 / 博客 / 社区
公司   关于 / 联系
法务   服务条款 / 隐私政策
─────────────────────────────────────
© 2026 洛书数洛 · Apache 2.0 · 开源透明
```

### 4.3 现有数据/后台路由处理

- `/game` 完整保留原 `/` 数据总览内容（8 彩种卡片 + 走势图入口）
- `/admin/*` 保留
- nav 不暴露 `/admin`，登录入口统一走 `/admin/login`（5A 阶段）/ `/login`（5B 阶段）
- **不重定向 `/` 到 `/game`**：直接用 landing 内容替换 `/`

## 5. Landing 页结构

```
┌──────────────────────────────────────────────────────────┐
│  [Nav — 洛书数洛 + 主链接 + 登录/注册]                    │
├──────────────────────────────────────────────────────────┤
│  HERO                                                     │
│    九宫数理，洛书之美                                      │
│    Lottery intelligence, classical math                   │
│    开源彩票数据 + 数理预测，REST API + Web 控制台           │
│    [立即开始 →]   [查看 API 文档]                          │
│                                                          │
│    ★ 271K 历史数据  ★ 8 彩种  ★ LSTM 预测  ★ 完全开源      │
├──────────────────────────────────────────────────────────┤
│  WHY LUÒSHŪ                                              │
│    ┌───────┐ ┌───────┐ ┌───────┐ ┌───────┐               │
│    │多模型 │ │完全开源│ │即时API│ │隐私保护│              │
│    │贝叶斯 │ │Apache │ │REST   │ │无账号 │               │
│    │马尔可夫│ │2.0    │ │<100ms│ │也能用 │               │
│    │LSTM   │ │       │ │       │ │       │               │
│    └───────┘ └───────┘ └───────┘ └───────┘               │
├──────────────────────────────────────────────────────────┤
│  SUPPORTED GAMES                                         │
│    [双色球] [大乐透] [3D] [P3] [P5] [七星彩] [快乐8] [七乐彩]│
├──────────────────────────────────────────────────────────┤
│  CODE SNIPPET                                            │
│    ┌────────────────────────────────────────┐            │
│    │ curl https://api.luoshu.dev/draws \     │            │
│    │   -H "Authorization: Bearer $KEY"      │            │
│    └────────────────────────────────────────┘            │
│    → 查看完整文档                                         │
├──────────────────────────────────────────────────────────┤
│  PRICING（完全免费）                                      │
│    · 不限 API key    · 不限调用量    · 可保存偏好          │
│    [免费开始 →]                                          │
├──────────────────────────────────────────────────────────┤
│  FAQ（accordion — client component）                      │
│    ▸ 这是赌博网站吗？                                     │
│    ▸ 预测准确率如何？                                     │
│    ▸ 数据来源？                                           │
│    ▸ 商业模式？                                           │
├──────────────────────────────────────────────────────────┤
│  FOOTER                                                  │
└──────────────────────────────────────────────────────────┘
```

## 6. 设计系统组件清单

新增 `app/components/marketing/`：

```
Hero.tsx                  — landing hero（H1 + tagline + CTA + 数据统计条）
Features.tsx              — 4 卡片特性网格
GameGrid.tsx              — 8 彩种卡片网格（hover 时显示预测入口）
ApiSnippet.tsx            — 代码片段（curl） + 语言切换（curl/js/py）
PricingBlock.tsx          — 完全免费说明（区别于未来 5E 的真价格卡片）
Faq.tsx                   — accordion 列表（client component）
MarketingNav.tsx          — 顶部 nav（server component，渲染时检测登录态 — 5A stub 渲染 [登录][注册]）
MarketingFooter.tsx       — 底部 footer
PageHeader.tsx            — 内部页面统一 header（H1 + breadcrumb + 可选描述）
PageShell.tsx             — 内部页面布局壳（nav + main + footer）
Container.tsx             — max-width 容器
Button.tsx                — 主/次/幽灵三种 button
Card.tsx                  — 卡片基础组件
Badge.tsx                 — 标签/徽章（金/琅/朱/翠/琥 5 色）
Icon.tsx                  — 包装 lucide 图标（如选用）
StatusBoard.tsx           — 服务状态聚合（client component，async fetch + 轮询）
BlogCard.tsx              — 博客卡片（5A 无内容，仅渲染 empty state）
ChangelogEntry.tsx        — changelog 单条
RoadmapItem.tsx           — roadmap 单条
GameLogo.tsx              — 8 彩种小图标（统一 SVG 风格）
```

**样式策略**：所有组件自带 module CSS（`ComponentName.module.css`），避免全局污染。Layouts/typography tokens 来自 `globals.css` 变量。

## 7. 内容文件 (`content/*.md`)

```
content/
  about.md          — 关于（团队 / 愿景 / 联系方式）
  terms.md          — 服务条款
  privacy.md        — 隐私政策
  roadmap.md        — 路线图（5A/5B/.../5H）
  changelog.md      — 更新日志（手动维护）
  faq.md            — FAQ（landing accordion 数据源）
```

每个 markdown 文件顶部 frontmatter：
```yaml
---
title: 关于洛书数洛
description: 九宫数理，洛书之美 — 团队与愿景
updated: 2026-08-25
---
```

5A 阶段可用 hardcoded fallback；如引入 `gray-matter`（optional dep）则可解析 frontmatter。

## 8. 系统状态聚合 (`/status`)

**聚合内容**：
- MySQL 连接（ping + latency）
- LSTM 模型可用性（检查 `data/models/*.json` 是否存在 — 8 彩种）
- 最近 collect 作业（来自 jobs 表 — 不依赖 5F，复用现有 schema）
- 整体状态：healthy / degraded / down

**UI**：
- 顶部 status pill（翠 / 琥 / 朱）
- 各子系统一行 + 状态 icon + 延迟数字
- 30 秒自动刷新（client component）

**实现**：`src/lib/marketing/status.ts` 暴露 `getSystemStatus(): Promise<SystemStatus>`，复用 `src/lib/db/client` 的 pool。

## 9. SEO 基础设施

- `app/sitemap.ts` → 生成 sitemap.xml（含所有 marketing 路由 + 所有 `/game/[code]` 动态路由）
- `app/robots.ts` → 生成 robots.txt
- `app/opengraph-image.tsx` → 1280×640 OG image（玄背景 + Logo + tagline）
- `app/layout.tsx` → `metadata` export：title（洛书数洛 · 标签）/ description / themeColor / icons
- 各 page.tsx → 独立 `metadata` export

## 10. 文件结构

### 新增

```
app/
  (marketing)/                    ← 新路由组
    layout.tsx                    ← marketing 布局壳（Nav + main + Footer）
    about/page.tsx
    docs/
      page.tsx
      layout.tsx
      quickstart/page.tsx
      api/page.tsx                ← stub：显示"OpenAPI 详细文档将在 5G 展开"
    status/page.tsx
    changelog/page.tsx
    roadmap/page.tsx
    pricing/page.tsx
    contact/page.tsx
    community/page.tsx
    blog/
      page.tsx                    ← stub：empty state
      [slug]/page.tsx             ← stub：404
    terms/page.tsx
    privacy/page.tsx

app/
  layout.tsx                      ← 改造：marketing nav 替换 games nav
  page.tsx                        ← 改造：landing
  icon.tsx                        ← 新：动态 favicon
  opengraph-image.tsx             ← 新：OG image
  sitemap.ts                      ← 新
  robots.ts                       ← 新

app/components/marketing/         ← 新组件目录（约 18 个文件）

content/                          ← 新内容目录（约 6 个 .md）
  about.md
  terms.md
  privacy.md
  roadmap.md
  changelog.md
  faq.md

src/lib/marketing/                ← 新
  meta.ts                         ← SEO defaults
  status.ts                       ← 系统状态聚合
  sitemap.ts                      ← 路由清单辅助
```

### 修改

```
app/layout.tsx                    ← nav 改造 + metadata
app/page.tsx                      ← landing 内容（重写）
app/globals.css                   ← 玄黑+金+琅 token 替换
next.config.ts                    ← （可选）sitemap/robots 已在 App Router 内置
package.json                      ← （可选）`gray-matter` 解析 content frontmatter
```

### 保持不动

```
app/game/...                      ← 所有数据查看路由
app/admin/...                     ← admin 后台
app/game/[code]/predict/...       ← predict-engine
src/lib/predict/...               ← 算法引擎
src/lib/db/...                    ← MySQL 层
```

## 11. 关键约束 & 决策记录

1. **不引入第三方 UI 库**：避免 MUI/Chakra/Ant 与现有 predict-engine UI（自建 CSS module）冲突。`lucide-react` 可选用于图标，但优先用内联 SVG。
2. **图标策略**：8 彩种 + 服务状态 + nav 用内联 SVG，统一颜色 token。lottie/animation 仅在 hero 装饰图考虑。
3. **营销文案**：所有中文文案需经过"是否过于承诺"过滤（见 3.5）。
4. **GitHub 链接占位**：5A 用 `https://github.com/fogyisland/lotteryanalysis`（现有 repo）；如未来 brand 改名可调整。
5. **不重写 `/game`**：保留原 8 彩种数据总览，只是 nav 移到"彩种"页。
6. **登录态 nav**：5A 阶段 MarketingNav 硬编码未登录态渲染（无 auth 集成）；5B 阶段替换为真 auth state。
7. **predict-engine 集成**：landing "支持彩种"卡片链向 `/game/[code]/predict`；不重复实现预测 UI。

## 12. 测试

### 类型 & 构建
- `npm run typecheck` — 0 errors
- `npm run build` — 0 新 warning（预存在的 Edge Runtime warning 不变）
- `npm test` — 所有现有测试通过（含 predict 63 + admin N）

### 端到端 smoke（curl）
- `/` 返回 200，HTML 含 "洛书数洛"、"九宫数理"、"完全免费"、"双色球"、"curl https://api.luoshu.dev"
- `/game` 返回 200，HTML 含 8 个彩种卡片（保留原内容）
- `/about` `/terms` `/privacy` `/pricing` `/contact` `/community` `/changelog` `/roadmap` `/status` `/blog` `/blog/foo` `/docs` `/docs/quickstart` `/docs/api` 全部 200
- `/admin/login` 仍 200（admin 入口未变）

### 性能 & 可访问性
- Lighthouse 移动端 ≥ 90，桌面 ≥ 95
- 键盘可达：Tab 顺序合理、focus ring 可见
- 对比度：fg/muted/dim 在 bg 上 ≥ WCAG AA
- 语义化：`<header>` `<nav>` `<main>` `<footer>` `<article>` 正确使用
- OG image / favicon 加载成功

### 内容校验
- 所有 marketing 页面无占位符 "Lorem ipsum" / "TODO"
- 中文文案不含 "中奖保证" "稳赚" 等违禁词
- footer 链接全部 200

### globals.css 替换说明
5A 将 globals.css 整体替换为玄黑+金+琅 token 系统。**注意**：当前 globals.css 已存在 4 主题（dark/light/ocean/forest）系统，是 predict-engine Task 14 commit 误带入的（来自此前未提交的 6 维冷热分析工作）。5A 替换会清除该 4 主题，predict-engine UI（PredictForm/PredictOutput/PredictClient 等）依赖的 `--card`、`--surface` 等变量名会被重新映射到 5A 的 token。Plan 阶段需提供映射表，确保 predict-engine 视觉不退化。

## 13. 实施任务拆分（writing-plans 阶段确定）

5A 拆分为下列 task（数量与切分在 plan 阶段根据 SDD 经验固定）：

1. **基础 + globals.css token** — 改 globals.css、layout.tsx metadata、icon.tsx、opengraph-image.tsx
2. **Nav + Footer + Layout shell** — MarketingNav / MarketingFooter / `(marketing)/layout.tsx`
3. **Landing 页** — Hero / Features / GameGrid / ApiSnippet / PricingBlock / Faq / page.tsx
4. **内部页面** — About / Terms / Privacy / Pricing / Contact / Community（基于 content/*.md）
5. **Status + Docs stub + Changelog + Roadmap + Blog stub** — 各 page.tsx + status.ts
6. **SEO** — sitemap.ts / robots.ts / 各页 metadata / OG image
7. **测试 & 验收** — typecheck/build/test/curl smoke/Lighthouse
8. **Commit & 文档** — DEPLOY.md 更新 + commit

## 14. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 玄黑主题与原 admin 暗色系冲突 | admin nav 不暴露；admin 内部仍可用原 dark 主题；如未来 admin 也想品牌化由 5F 处理 |
| 中文字体加载慢 | 用 `font-display: swap` + preload critical subset |
| Marketing 与 predict-engine 视觉割裂 | 共用 globals.css token；marketing 组件 module CSS 与 predict-engine `app/globals.css` 兼容 |
| Status 页 MySQL 慢 | 加 5s 超时 + Redis-style 缓存（5A 不实装，5F/未来做） |
| 大量新路由膨胀 Next.js 构建 | 静态 markdown 页用 RSC；不引入 ISR；page.tsx 保持轻量 |
| 现有 `/` 用户书签失效 | 不重定向，直接换内容；旧"数据总览"链接 nav 仍可达（"彩种"页） |

## 15. Out of Scope（明确不做，避免 scope creep）

- 用户体系（5B）
- API key / 限流 / 计量（5C/5D）
- 付费 / Stripe（5E）
- 用户控制台（5F）
- 完整 OpenAPI docs（5G）
- SDK（5H）
- 真实博客内容、changelog 自动生成
- 邮件订阅、推送通知
- i18n 国际化
- 真实 SEO 工具接入（百度站长 / Google Search Console）
- 性能监控（Sentry / Prometheus）
- 服务端 A/B 测试框架
- 多语言 favicon / 多区域合规

---

**Status**: DRAFT (待用户审阅)
**Author**: 5A brainstorm session
**Date**: 2026-08-25
**Predecessor**: predict-engine (5/4 — 已 ship)
**Successor**: 5B 公共用户系统（待 5A 完成后启动 brainstorm）