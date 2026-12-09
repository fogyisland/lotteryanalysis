# 三阶段界面架构

项目按访问权限与用途划分为三个独立界面阶段，各自有独立的布局、导航与入口。

## 阶段一：公开首页（`/`）

- 路由组：`app/(marketing)/`
- 导航：`MarketingNav`（首页 / 数据中心 / API 示例 / 主题 / 进入个人空间）
- 页脚：`MarketingFooter`
- 访客可访问，介绍项目、能力、MCP 接入与开源信息。
- 数据访问入口统一指向个人区；未登录点击会先到登录页。

## 阶段二：个人空间（`/app`，需登录）

- 路由：`app/app/`
- 布局：`app/app/layout.tsx`（服务端 `getSession()` 二次校验）
- 导航：`PersonalNav`（概览 / 数据中心 / 后台入口 <admin> / 用户邮箱 / 退出）
- 页面：
  - `/app` 个人概览（欢迎页、数据指标、快捷入口）
  - `/app/games` 数据中心（彩种搜索与卡片）
  - `/app/games/[code]` 彩种详情与最近开奖
  - `/app/games/[code]/numbers` 号码冷热与多维分析
  - `/app/games/[code]/trend` 年度销量与奖池趋势
  - `/app/games/[code]/predict` 模型预测实验
- 任何已登录用户（admin / member）均可进入。
- 原 `/game/*` 旧链接通过 `app/game/layout.tsx` 重定向到 `/app/games`，组件与 server action 保留复用。

## 阶段三：后台管理（`/admin`，仅管理员）

- 路由：`app/admin/`
- 布局：`app/admin/(authed)/layout.tsx`（左侧固定导航，移动端折叠为抽屉）
- 导航：`app/admin/AdminSidebar.tsx`，分「运营 / 系统」两组
  - 运营：总览 `/admin/overview`、采集控制 `/admin`、任务中心 `/admin/jobs`、数据管理 `/admin/data`
  - 系统：用户管理 `/admin/users`、审计日志 `/admin/audit`、备份与迁移 `/admin/backup`、通知与调度 `/admin/settings`、系统状态 `/admin/system`
- 页面：
  - `/admin/overview` 运营总览（开奖/任务/用户指标、采集成功率、快捷入口、最近任务）
  - `/admin` 采集控制（彩种覆盖、批量/单彩种采集、单彩种或全部彩种的「全量」历史回补、最近任务）
  - `/admin/jobs` 任务中心（按彩种/状态/日期筛选与分页、日志入口、失败任务重跑/回滚、清理历史任务）
  - `/admin/data` 数据管理（数据概况、按日期/期号筛选与分页、行内编辑补录、批量删除、CSV 导出）
  - `/admin/users` 用户管理（新建账号、角色切换、重置密码、强制下线、删除账号、最近登录记录；含当前账号与最后一个管理员保护）
  - `/admin/audit` 审计日志（按动作/操作人筛选与分页）
  - `/admin/logs` 采集日志文件浏览（`data/raw/<彩种>/.log`，在线预览 ≤2 MB 或下载）
  - `/admin/logs/[jobUuid]` 任务日志流（SSE）
  - `/admin/backup` 应用内 ZIP 备份（导出/导入，导入只补缺失期号；含服务端定时备份归档下载）
  - `/admin/settings` 通知与调度设置（调度/告警/企微/SMTP，采集范围、保留与清理策略、定时备份）
  - `/admin/system` 系统状态（数据库连通性、运行环境、调度配置、运行中任务）
- 仅 `session.role === 'admin'` 可访问；普通成员访问会被重定向到 `/app?notice=admin_only` 并看到无权限提示。

## 鉴权实现

- `proxy.ts` 的 matcher 覆盖 `/app/:path*` 与 `/admin/:path*`。
- `src/lib/auth/admin-guard.ts` 的 `checkStageAuth()`：
  1. 公开路径与非守卫路径直接放行；
  2. 未登录访问个人区或后台 → 302 到 `/admin/login`；
  3. `/admin/*` 要求 `role === 'admin'`；
  4. 兼容无 `role` 字段的历史会话（按 member 处理）。
- 会话：`src/lib/auth/session.ts` 的 `SessionPayload` 含 `role: 'admin' | 'member'`。
- 开放注册：`registerUser` 允许任何人注册个人账号；**首个用户自动成为 admin**（初始化系统），后续注册用户均为 member。重复邮箱拒绝（`EmailTakenError`）。
- 登录页提供「登录 / 免费注册」切换；注册与登录成功后统一跳转 `/app`。
- 首次部署可访问 `/setup` 初始化向导：创建管理员 → 可选配置企微/邮件通知 → 进入个人空间。已有用户时该页重定向到登录页。

## 种子数据（Seeds）

`src/lib/db/seed.ts` 提供幂等种子：

- **8 个彩种**：写入 `games` 表，source 取各彩种注册的第一个数据源（采集后会由 `upsertGame` 更新/拼接真实来源）
- **默认设置键**：`schedule` / `alerts` / `poll` / `notify` / `smtp` / `collect` / `retention` / `backup`（不写 `last_triggered_date`、`last_backup_date`）

`INSERT IGNORE` 保证不覆盖已有数据：用户改过的设置、采集后的真实来源都会保留。

播种时机：
1. 初始化向导创建管理员后自动播种（`app/setup/actions.ts`）
2. 后台采集控制页发现 `games` 表为空时自愈播种（`app/admin/(authed)/page.tsx`）
3. 手动：`npm run seed`（已有环境补种用）

## 通知通道

1. 企业微信群机器人：`notify` settings 键（多群、按事件订阅）
2. 通用 Webhook：`alerts` settings 键（发送原始 JSON）
3. 邮件 SMTP：`smtp` settings 键（`src/lib/notify/email.ts`），后台「设置 → 邮件通知（SMTP）」可配置服务器/端口/账号/收件人/订阅事件并测试发送；密码在 UI 不回显，留空表示沿用旧值。

初始化向导可在部署时一次性配置企微与邮件；之后均可在后台设置页修改。

## 测试覆盖

- `test/auth/stages.test.ts`：三阶段路由的放行/重定向矩阵、旧会话兼容。
- `test/auth/proxy.test.ts`、`test/auth/e2e.test.ts`：既有鉴权与登录流程。
