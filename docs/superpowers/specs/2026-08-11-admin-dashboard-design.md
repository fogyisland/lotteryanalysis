# /admin 后台管理 — 子项目 1/4：Dashboard 只读后台

日期：2026-08-11

> 这是 `/admin` 后台四个子项目中的第一个。
> 后续子项目：(2) 触发采集 + replay，(3) 实时日志流，(4) 调度 + 报警 + 设置。
> 本 spec 仅覆盖 (1) Dashboard 只读。

## 目标

让本地开发者在 `localhost:3000/admin` 看到当前数据库与采集栈的现状，无需查 SQL 或翻 `data/raw/` 目录。具体回答三个问题：

1. **每个彩种当前有多少期？** 第一次开奖是什么时候？
2. **每个彩种最近一次采集是什么时候？**
3. **每个彩种的原始存档与最近 fetch 批次有什么？**

## 部署场景

- 本地开发：仅在 `npm run dev` 时使用，localhost only。
- **不**做身份验证 / 权限 / API key。
- **不**部署到公网。
- 后续子项目若引入触发动作，需要重新评估（公网暴露必须加验证）。

## 范围（做什么）

### 数据层（已有脏代码 → 入库）

`app/lib/db.ts` 内的三个符号已写好但未提交：

- `GameAdminRow` 接口
- `adminListGames(): GameAdminRow[]` — 列出所有 game + 期数 + 首末次开奖 + 最近 fetch 时间
- `recentFetchTimes(code, limit=5)` — 单彩种按 fetched_at 去重取最新 N 次采集

`app/lib/archive.ts`：

- `ArchiveFile` 接口（name / size / mtime）
- `listArchives(gameCode): ArchiveFile[]` — 列出 `data/raw/{game}/` 全部文件，按 mtime 倒序

### 页面（新建）

`app/admin/page.tsx` —— 单页 Dashboard，server component，零客户端 JS。

### 组件（新建）

| 组件 | 文件 | 职责 |
|---|---|---|
| `AdminTable` | `app/admin/AdminTable.tsx` | 11 行彩种表 + 每行 `<details>` 折叠 |
| `ArchiveList` | `app/admin/ArchiveList.tsx` | 单彩种 archive 列表（行内组件） |
| `FetchHistory` | `app/admin/FetchHistory.tsx` | 单彩种最近 fetch 记录（行内组件） |

## 范围（不做什么）

- ❌ 不做身份验证 / 权限
- ❌ 不写 API route / server action（不触发任何写入）
- ❌ 不做触发按钮 / 实时日志流 / 调度 / 报警 / 设置
- ❌ 不引入新的数据库查询
- ❌ 不做客户端状态管理

## 列定义

每行 6 列：

| 列 | 来源字段 | 渲染 |
|---|---|---|
| 彩种 | `name` + `code` | name 大字、code 等宽小字 |
| 来源 | `source` | 单字母 chip：`cwl` / `sporttery` / `zhcw` |
| 期数 | `count` | 千分位整数 |
| 首次 | `first_issue_date` | YYYY-MM-DD 或 `—` |
| 最近采集 | `last_fetched_at` | YYYY-MM-DD HH:MM（截取到分钟）或 `—` |
| 状态 | derived | 见下方 |

**状态派生规则**（无新字段，基于现有字段计算）：

- `last_fetched_at` 为 `null` → `.admin-badge.error` 文案「从未采集」
- `last_fetched_at` 与 `Date.now()` 差 < 24 小时 → `.admin-badge.live` 文案「24h 内」
- 其余 → 默认 `.admin-badge` 文案「N 天前」

## 行内折叠

每行用原生 `<details>` 包裹：

```
<tr>
  <td>...折叠摘要...</td>
</tr>
<tr class="details-row">
  <td colspan="6">
    <details>
      <summary>查看存档与采集记录</summary>
      <ArchiveList files={listArchives(code)} limit={5} />
      <FetchHistory entries={recentFetchTimes(code, 5)} />
    </details>
  </td>
</tr>
```

- 折叠默认收起（节省首屏 DOM）
- 同一时刻允许多行展开

### ArchiveList

- 接收 `files: ArchiveFile[]` 与 `limit: number`
- 显示前 `limit` 条
- 末尾追加 `共 N 条`（N > limit 时显示，否则省略）
- 每条：`name`、`size`（KB，保留 1 位小数）、`mtime`（YYYY-MM-DD HH:MM）
- 文件名过长时省略中间（`name.length > 32` → 截首 16 + `…` + 末 12）

### FetchHistory

- 接收 `entries: { fetched_at: string; issues: number }[]`
- 每条：`fetched_at`（YYYY-MM-DD HH:MM）+ 该批次写入 `issues` 期
- 空数组 → 「尚无采集记录」

## 文件清单

新建：

- `app/admin/page.tsx`
- `app/admin/AdminTable.tsx`
- `app/admin/ArchiveList.tsx`
- `app/admin/FetchHistory.tsx`

已有（脏代码，本 spec 入库）：

- `app/admin/layout.tsx`
- `app/lib/archive.ts`
- `app/lib/db.ts` 中三个符号

## 数据流

```
GET /admin (Next.js server component)
  └─ app/admin/page.tsx
       ├─ adminListGames() → GameAdminRow[11]
       └─ <AdminTable rows={...}>
            └─ <tr><details>
                 ├─ <ArchiveList  files={listArchives(row.code)} limit={5} />
                 └─ <FetchHistory entries={recentFetchTimes(row.code, 5)} />
```

所有读取都是 SQLite 直接查询 + `fs.readdirSync`，无异步、无缓存、无客户端 hydration。

## 错误处理

- `data/lottery.db` 不存在 → `adminListGames()` 抛错 → Next.js 默认 error.tsx（不写自定义错误页，因为本地开发默认行为已足够）。
- `data/raw/{code}/` 目录不存在 → `listArchives` 返回 `[]`（已有 try/catch 处理，行为见 `app/lib/archive.ts:18-21`）。
- 数据库读取失败 → 不做降级 UI；让错误冒泡到 Next.js 错误页。

## 测试

### 必测

**`app/lib/archive.ts`** —— 1 个 describe / 2 个 case：

- 目录存在且有文件 → 返回按 mtime 倒序的文件列表
- 目录不存在 → 返回 `[]`

**`app/lib/db.ts`** —— `adminListGames` + `recentFetchTimes` 共 3 个 case：

- `adminListGames`：seed 2 个 game + 各 1 条 draw，断言返回 2 行且字段齐全
- `recentFetchTimes`：seed 同 gameCode 多 `fetched_at`，断言按 `fetched_at DESC` 去重排序
- `recentFetchTimes` 默认 limit = 5：seed 7 次采集，断言只返回 5 条

### 不测

- 页面组件（server component，纯渲染，回归靠 `npm run dev` + 浏览器目测）
- 既有 `listGames` / `gameSummary` 等（已在 Phase 1 测过，不重测）

## 实施分解（4 task）

1. 入库脏代码 + 新增 archive 单元测试（让 adminListGames / recentFetchTimes / listArchives 测试先行覆盖数据层）
2. 写 `ArchiveList` + `FetchHistory` 行内组件
3. 写 `AdminTable`（含 `<details>` 折叠逻辑）
4. 写 `app/admin/page.tsx`，端到端打通

每 task 独立 commit、独立可测。

## Self-Review（写 spec 时）

- ✅ Spec 覆盖「做什么」「不做什么」「列定义」「状态规则」「折叠内容」「文件清单」「数据流」「错误处理」「测试」
- ✅ 无 TBD / TODO / "fill in details"
- ✅ 子项目 1/4 边界清晰：未越权做触发 / 流 / 调度
- ✅ 复用既有脏代码，未引入新数据查询
- ✅ 测试范围明确（数据层测、UI 不测）

## 执行交接

完成后由 writing-plans 拆 task 出实现计划。
