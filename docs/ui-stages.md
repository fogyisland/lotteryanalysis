# 三阶段界面架构

项目按访问权限与用途划分为三个独立界面阶段，各自有独立的布局、导航与入口。

## 阶段一：公开首页（`/`）

- 路由组：`app/(marketing)/`
- 导航：`MarketingNav`（首页 / 数据中心 / API 示例 / 帮助 / 关于 / 主题 / 进入个人空间）
- 页脚：`MarketingFooter`（产品 / 支持 / 资源三栏）
- 访客可访问，介绍项目、能力、MCP 接入与开源信息。
- 数据访问入口统一指向个人区；未登录点击会先到登录页。

### 公开子页：`/help`（使用帮助）与 `/about`（关于）

- 路由：`app/(marketing)/help/page.tsx`、`app/(marketing)/about/page.tsx`
  （同属营销布局，共享导航与页脚；`dynamic = 'force-dynamic'`）
- 文案与数据分别在 `src/lib/marketing/help.ts`、`src/lib/marketing/about.ts`
  （与 `Features.tsx` 等营销组件同样把内容写在 TS 里 —— 现有 markdown 解析器
  `src/lib/marketing/content.ts` 只支持一层数组，装不下「章节 → 条目」两层结构）。
- **帮助页**：快速开始三步 → 功能地图（六大模块 + 入口）→ 使用指引
  （看数据 / 跑预测 / 接入 MCP / 账号权限）→ 复用 `content/faq.md` 的常见问题 → CTA。
  预测相关章节必须带「仅供数据分析与娱乐」免责说明（有测试守着）。
- **关于页**：项目简介 → 技术栈 → 数据来源与更新机制 → 作者与致谢 → 开源 CTA。
  顶部固定挂免责声明（「不涉及任何投注、支付或中奖承诺」）。
- 两个页面都挂在三处菜单：营销导航、营销页脚「支持」栏、个人空间导航
  （`PersonalNav` 末两项）。

## 阶段二：个人空间（`/app`，需登录）

- 路由：`app/app/`
- 布局：`app/app/layout.tsx`（服务端 `getSession()` 二次校验）
- 导航：`PersonalNav`（概览 / 数据中心 / 预测历史 / MCP 令牌 / 帮助 / 关于 /
  后台入口 <admin> / 用户邮箱 / 退出）
- 页面：
  - `/app` 个人概览（欢迎页、数据指标、快捷入口）
  - `/app/games` 数据中心（彩种搜索与卡片）
  - `/app/games/[code]` 彩种详情与最近开奖
  - `/app/games/[code]/numbers` 号码冷热与多维分析
  - `/app/games/[code]/trend` 年度销量与奖池趋势
  - `/app/games/[code]/predict` 模型预测实验
  - `/app/predictions` 预测历史（按人隔离）
  - `/app/mcp` MCP 令牌（生成 / 吊销自己的令牌）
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
- 首次部署可访问 `/setup` 初始化向导（四步）：
  1. **数据库连接** —— 主机 / 端口 / 用户名 / 密码 / 库名；写进部署的配置文件
     （生产是 `/var/lib/lottery/lottery.env`，本地是项目根的 `.env`；只改
     `MYSQL_*` 这几行，其它键原样保留），当前进程立即重连生效，
     不用重启服务。页首显示**当前生效的配置来源**（进程内覆盖 / 进程环境变量 /
     配置文件 / 尚未配置），并按现值预填表单（密码永不回显）。
     写不进配置文件时给出明确提示：连接仍然生效，但**重启后会丢**。
  2. **管理员账号** —— 邮箱 + 密码，建立会话（首个账号自动是 admin）。
  3. **网站名称** —— 网站名 + 一句话介绍，用于页面标题、侧栏、登录页与分享图。
  4. **初始化与 seeds** —— 建表 + 播种并给出摘要；可选顺手配置企微 / 邮件通知。
     幂等，可重复执行。**种子不含开奖历史**，之后要导入开奖数据 ZIP。

- **MCP 令牌**（个人空间 → MCP 令牌）：
  - 令牌按人发放，存数据库（`mcp_tokens` 表），**不在环境变量里**。
  - 普通账号自助生成**查询级**令牌（5 个只读工具）；**admin 角色**可自助生成
    **管理级**令牌（全部 8 个工具，含触发采集 / 查任务 / 发企微）。
  - 明文只在生成时显示一次（服务端只存 sha256 摘要）；默认 90 天过期，可自选
    1–365 天，随时可吊销。持有人被降级为成员时，管理级令牌立即失效。
  - 后台「MCP 令牌」页能看到全部令牌并强制吊销任何人的（记审计日志）。

## 种子数据（Seeds）

### 彩票域静态数据：`src/lib/lottery/catalog.ts`

彩种名称、发行机构、主号区间（闭区间）、主号个数、特别号区间与称呼、组合规则
区间、采集数据源、八卦适用性，全部集中在这一个目录里。展示层 `app/lib/games.ts`
的 `GAMES` 与预测层 `src/lib/predict/game-meta.ts` 的 `GAME_META` 都从它派生，
不存在第二份定义。

目录里的号码区间统一是**闭区间**：

| 彩种 | 主号区间 | 主号个数 | 特别号 |
| --- | --- | --- | --- |
| 双色球 | 1–33 | 6 | 蓝球 1–16 × 1 |
| 福彩3D | 0–9 | 3 | — |
| 七乐彩 | 1–30 | 7 | 特别号 1–30 × 1 |
| 快乐8 | 1–80 | 20 | — |
| 超级大乐透 | 1–35 | 5 | 后区 1–12 × 2 |
| 排列3 | 0–9 | 3 | — |
| 排列5 | 0–9 | 5 | — |
| 七星彩 | 0–9 | 6 | 特别号 0–14 × 1 |

数字型彩种的 `0` 是合法号码，统计与分析都必须把下界传成 0。

### 落库：`src/lib/db/seed.ts`

幂等种子，写入 `games` 表的完整玩法元数据（`category` / `main_count` /
`main_min` / `main_max` / `has_special` / `special_min` / `special_max` /
`special_count` / `special_label` / `rule_ranges`）+ 默认设置键
（`schedule` / `alerts` / `poll` / `notify` / `smtp` / `collect` /
`retention` / `backup`，不写 `last_triggered_date`、`last_backup_date`）。

规则：

- 彩种的**静态元数据**以目录为准，每次播种刷新；`source`（采集后的真实来源）与
  `first_issue_date` **不覆盖**
- 设置用 `INSERT IGNORE`，用户改过的值保留；**缺失的键会被补齐**
- `normalizeGameSources()` 把 `games.source` 里重复拼接的来源去重
  （历史上 ssq 会累积成 `zhcw,cwl,zhcw,cwl,...`）

播种时机：

1. **每次进程启动**（`src/instrumentation.ts`）—— 代码新增了配置项或彩种字段后，
   老库也能自动补齐，不需要重跑初始化向导
2. 初始化向导创建管理员后（`app/setup/actions.ts`）
3. 后台采集控制页发现 `games` 表为空时自愈播种（`app/admin/(authed)/page.tsx`）
4. 手动：`npm run seed`（已有环境补种用）

`games` 表新增的 10 列由 `applyMigrations()` 幂等补列，老库直接部署即可。

## 采集计划与训练计划

后台的两类定时任务，各自一张计划表，各自带自己的时间表：

- `collect_plans` —— **抓取计划**（触发时刻、模式、覆盖彩种）。默认播种**两条**：
  - `daily` —— 当天开奖后的首次抓取，沿用 `settings.schedule.fireAt`（**22:00**）。
  - `verify` —— **复采校验**（23:30）：兜底 + 告警。23:30 时所有彩种都已过宽限期
    30 分钟，还缺数据就一定是数据源坏了 → `failed` → `job_failed` 告警。

  有启用的计划时按计划触发，全部停用才回退到旧的全局开关。

  默认时间从 02:30 改成 22:00 是因为开奖时间：双色球 21:15、七乐彩 21:15、
  大乐透/3D/排列3/排列5/七星彩 21:25、快乐8 21:30。凌晨两点跑「抓当天」时所有彩种
  都还没开奖，任务必然落进 `no_data`，当天的新期号一次都抓不到。

  宽限期 30 分钟取**闭区间**：定时采集正好安排在开奖后 30 分钟，开区间会把
  「开奖那一刻数据源还没入库」判成失败，每天误报一次。
- `train_plans` —— **训练预设 + 周计划**（`fire_at` + `fire_days`，0=周日）。
  默认播种三档：快速验证（10 轮 / 批 64，手动）、日常训练（30 轮 / 批 32，
  每周一 03:00）、完整重训（100 轮 / 批 32，每周六 03:00）。

训练按周排而不是按天：纯 JS 后端下 30 轮约 45 分钟/彩种，每天跑既没意义也
抢 CPU。

采集任务的空响应分三态（`fetched` / `no_data` / `failed`），判定依据是彩种的
开奖时间表：今天不是该彩种开奖日 → `no_data`；还没到开奖时间或刚过开奖时间
（30 分钟宽限，含边界）→ `no_data`；过了宽限期仍无数据 → `failed`（触发
`job_failed` 告警）。

> `no_data` 只在源真的返回空时出现。recent 模式打的是历史查询接口，返回最近
> N 期 —— 今天不开奖的彩种照样会返回上一期数据（幂等 upsert），不会误判。
> 同一轮也是补漏机制：昨天漏掉的期号今天会被捞回来。

计划每次刷新都会写审计日志（`action='collect_plan_run'` / `'train_plan_run'`），
在 `/admin/audit` 里能筛出来。

## 模型版本与评测（`/admin/train`）

- 每次训练把产物另存一份到 `data/models/history/<彩种>/<版本>-*`，
  每个彩种保留 10 个版本（最近的 3 个 + 评分最好的若干个）。
- 每次「生成号码分析」时，历史版本也各跑一遍，记录该版本自己的逐号概率分布
  与推荐组合；开奖后回填命中数与 **Brier 校准分**。
- 「模型版本排行」可按**彩种**切换，也可用三个排序键切换：校准分 Brier（默认，
  越小越准）、主号平均命中、样本数。没有校准分的老记录（`brier` 为 NULL）排在
  有校准分的版本后面。命中个数样本少时基本是噪声排序，只能当参考。
- 训练随机源固定：种子由「彩种 + 轮数 + 批大小 + 数据快照」派生，同参数同数据
  ⇒ 权重逐字节相同，差异出现就一定是数据或参数变了。
- **CPU 配额**：训练是唯一能吃满 CPU 的进程，占用被限制在整机的 90%
  （默认给系统留 10%，按核数换算：16 核 ≈ 14.4 核、1 核 = 0.9 核），
  并在 POSIX 上降调度优先级；systemd 另有 `CPUQuota` 硬上限。
  可在「通知与调度 → CPU 配额」里改（环境变量 `LOTTERY_CPU_MAX_RATIO` 优先）。

## 通知通道

1. 企业微信群机器人：`notify` settings 键（多群、按事件订阅）
2. 通用 Webhook：`alerts` settings 键（发送原始 JSON）
3. 邮件 SMTP：`smtp` settings 键（`src/lib/notify/email.ts`），后台「设置 → 邮件通知（SMTP）」可配置服务器/端口/账号/收件人/订阅事件并测试发送；密码在 UI 不回显，留空表示沿用旧值。

初始化向导可在部署时一次性配置企微与邮件；之后均可在后台设置页修改。

## 测试覆盖

- `test/auth/stages.test.ts`：三阶段路由的放行/重定向矩阵、旧会话兼容。
- `test/auth/proxy.test.ts`、`test/auth/e2e.test.ts`：既有鉴权与登录流程。
