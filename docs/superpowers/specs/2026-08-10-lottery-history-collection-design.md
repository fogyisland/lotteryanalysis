# 中国彩票历史开奖数据采集与分析系统 — 设计文档

日期：2026-08-10

## 目标

采集 8 个国内彩种从开办至今的全部历史开奖数据，存入本地 SQLite，并在其上构建分析与可视化应用。

## 数据源调研结论（已实测验证）

### 可用的官方 API

**福彩**（`www.cwl.gov.cn`）

```
GET https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice
    ?name={ssq|3d|qlc|kl8}&pageNo=1&pageSize=1000&systemType=PC
Headers: User-Agent + Referer: https://www.cwl.gov.cn/ygkj/wqkjgg/
```

单页最多可返回 1000 条。返回字段：`code`(期号)、`date`、`red`、`blue`、`sales`、`poolmoney`、`prizegrades[]`、`content`(一等奖中奖地区文字描述)。

**体彩**（`webapi.sporttery.cn`）

```
GET https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry
    ?gameNo={85|35}&provinceId=0&pageSize=100&isVerify=1&pageNo=1
Headers: User-Agent + Referer: https://static.sporttery.cn/
```

单页硬上限 100 条。返回字段：`lotteryDrawNum`、`lotteryDrawTime`、`lotteryDrawResult`、`prizeLevelList[]`、`poolBalance`、`totalSaleAmount`、`drawPdfUrl` 等。

### 彩种覆盖情况

| 彩种 | 数据源 | 参数 | 期数 | 阶段 |
|---|---|---|---|---|
| 双色球 | 福彩 API | `name=ssq` | 2049 | 一 |
| 福彩3D | 福彩 API | `name=3d` | 4716 | 一 |
| 七乐彩 | 福彩 API | `name=qlc` | 2049（存疑） | 一 |
| 快乐8 | 福彩 API | `name=kl8` | 2032 | 一 |
| 大乐透 | 体彩 API | `gameNo=85` | 2907 | 一 |
| 排列3 | 体彩 API | `gameNo=35` | 7686 | 一 |
| 排列5 | 公告 PDF | `pdf.sporttery.cn/28300/{n}/{n}.pdf` | — | 二 |
| 七星彩 | 公告 PDF | `pdf.sporttery.cn/17100/{n}/{n}.pdf` | — | 二 |

注意事项：

- 福彩 3D 的参数是 `name=3d`，`fc3d` 返回 404。
- 七乐彩 `total` 报 2049，与双色球完全相同，该值可疑。**翻页终止条件不得依赖 `total`**，应以"返回条数为 0"为准。
- 排列5 和七星彩在 `getHistoryPageListV1` 上不可用：穷举扫描 gameNo 全区间后，仅 35、85、90、94、98 有数据，排5/七星彩的各种候选参数均返回 `success:true, total:0`。其公告 PDF 可访问且为文本型（非扫描图像）。

### 两个硬约束

**约束一：逐期分省明细在官方渠道不存在。**

- 福彩 `content` 字段仅有一等奖中奖省份的文字描述（如"湖南1注，广东1注，新疆1注，深圳1注，共4注"），`sales` 与 `poolmoney` 均为全国合计。
- 详情页（`detailsLink`）同样只有省份名与注数，无分省销量。
- 体彩公告 PDF 经实际下载解析（大乐透、排3、排5 三个彩种样本），全文搜不到任何省份名，也无嵌入图像。

**决策**：降级为只存一等奖中奖地区（`winner_regions` 表），放弃分省销量与分省各奖等明细。

**约束二：排列5 与七星彩无 API。**

**决策**：分两阶段。第一阶段完成 6 个有 API 的彩种，第二阶段以独立 adapter 补充 PDF 解析，不阻塞主体。

### 采集规模

全量回填 6 个彩种约需 **120 个 HTTP 请求**（福彩 4 个彩种约 14 页 @ pageSize=1000，体彩 2 个彩种约 107 页 @ pageSize=100）。

这个量级决定了架构选择：**重爬成本极低，无需断点续传、任务队列或增量游标**。

## 技术栈

Node / TypeScript + SQLite（`better-sqlite3`）+ Next.js。测试用 Vitest，图表用 Recharts，采集脚本用 `tsx` 运行。

## 架构

单一 Next.js 应用，非 monorepo。采集脚本与 Web 层共享 `src/lib` 与同一个 SQLite 文件。

```
lottery/
├── data/
│   ├── lottery.db              # SQLite，唯一数据出口
│   └── raw/{game}/{page}.json  # 原始响应存档
├── src/
│   ├── lib/
│   │   ├── db/          client.ts, schema.sql, migrate.ts
│   │   ├── sources/     types.ts, cwl.ts, sporttery.ts, registry.ts
│   │   ├── archive.ts   # raw 落盘与回放
│   │   └── analysis/    # 统计查询，纯函数
│   ├── scripts/collect.ts
│   └── app/             # Next.js 页面
```

### 核心边界

`sources/types.ts` 定义 `LotterySource` 接口，每个数据源负责"翻页抓取 + 归一化"，对外只暴露 `fetchAll(): AsyncIterable<NormalizedDraw>`。

福彩与体彩的字段差异完全封装在各自 adapter 内，`collect.ts` 与数据库层不出现任何源特有字段名。第二阶段的 PDF 彩种只需新增一个 adapter 实现，其余代码不变。

Web 层用 Server Components 直接读 SQLite（`better-sqlite3` 为同步 API，本地单用户场景无需额外 API 层）。

## 数据模型

### `games`

彩种字典。`code` (PK，如 `ssq`/`dlt`)、`name`、`source`、`first_issue_date`。

`code`、`name`、`source` 由 registry 静态定义并在迁移时写入；`first_issue_date` 不硬编码，由采集完成后取该彩种 `draws` 中最早的 `draw_date` 回填。

### `draws`

一期一行。主键 `(game_code, issue)`。

| 字段 | 说明 |
|---|---|
| `draw_date` | 开奖日期 |
| `numbers_main` | JSON 数组文本，如 `["02","13","14","16","20","24"]` |
| `numbers_special` | JSON 数组文本，如 `["05"]`，无特别号时为 `[]` |
| `sales_amount` | 销售额，**单位分，INTEGER** |
| `pool_amount` | 奖池，**单位分，INTEGER** |
| `source_ref` | 指向 `data/raw/` 存档文件的路径 |
| `fetched_at` | 采集时间戳 |

设计理由：

- 号码存**字符串**而非整数，以保真前导零（3D 开出 `7,0,8`，双色球为 `02`）。
- 号码存 **JSON 数组**而非逗号分隔，以便直接用 SQLite `json_each()` 展开做频次统计，无需维护派生表。
- 金额存**分为单位的整数**。各源格式不统一，均在 adapter 内归一化：福彩 ssq 为 `"583235682"`（纯整数），福彩 kl8 为 `"87107772.70"`（带小数），体彩为 `"817,996,545.38"`（千分位 + 小数）、`"46,937,518"`（千分位无小数）。奖池达亿级，浮点求和会累积误差，故一律先去千分位再按分转整数。

### `prize_tiers`

一期多行。主键 `(game_code, issue, tier_key)`。

字段：`tier_key`、`tier_label`、`tier_order`、`winner_count`、`prize_per_bet`、`total_prize`。

各源的奖级标识差异很大，不能统一成数字奖等：

| 源 | 原始字段 | 取值示例 |
|---|---|---|
| 福彩 ssq/qlc | `prizegrades[].type` | 数字 `1`–`7` |
| 福彩 kl8 | `prizegrades[].type` | 字符串 `"x10z10"`（选10中10），共 20+ 个奖级 |
| 体彩 dlt | `prizeLevelList[].prizeLevel` | `"一等奖"`、`"一等奖(追加)"` |
| 体彩 pl3 | `prizeLevelList[].prizeLevel` | `"直选"`、`"组选3"`、`"组选6"` |

因此：

- `tier_key` 存**源的原始标识字符串**（ssq 为 `"1"`，kl8 为 `"x10z10"`，dlt 为 `"一等奖(追加)"`，pl3 为 `"直选"`）。大乐透的追加奖级靠此区分，不能用数字奖等作主键。
- `tier_label` 存人类可读名称。ssq/qlc 由 adapter 内的 `1→一等奖 … 7→七等奖` 映射产生；其余源原始值本身可读，直接沿用。
- `tier_order` 存**该奖级在源数组中的下标**。这是唯一对所有源都成立的排序依据——不使用 `type`（kl8 为字符串）也不使用 `sort`（仅体彩有）。

### 空值语义

福彩 `typenum` / `typemoney` 存在两种"零"，**必须区分**：

- **空字符串** `""` 表示该彩种不存在此奖级（双色球固定返回 `{"type":7,"typenum":"","typemoney":""}`，因为双色球没有七等奖）。此时**不写入该行**。
- **`"0"`** 表示该奖级存在但本期零注中奖（如七乐彩 `{"type":1,"typenum":"0","typemoney":"0"}`）。此时**正常写入，值为 0**。

把空串当 0 处理会凭空造出一个不存在的奖级，污染所有按奖级聚合的统计。

### `winner_regions`

一等奖中奖地区。主键 `(game_code, issue, region)`，字段 `bet_count`。

由 adapter 解析福彩 `content` 字段的中文描述得到。**这张表天然不完整**——解析失败或源数据缺失时不产生行。查询侧必须区分"无记录"与"零注"两种语义。

### 真相源

`draws` 为唯一真相源，`prize_tiers` 与 `winner_regions` 均可由 `data/raw/` 存档重建。金额与号码不做有损转换。

## 采集层

`collect.ts` 的全部逻辑：遍历 registry 中的彩种 → 调用 adapter 的 `fetchAll()` → 在单个事务内 upsert。无增量分支，无游标状态。

**翻页**：福彩 `pageSize=1000`，体彩 `pageSize=100`。终止条件为返回条数为 0，不使用 `total` 字段（见前述七乐彩 `total` 可疑）。

**限速**：请求间固定延迟 300ms。全量约 120 请求，耗时一分钟出头。此项为对官方站点的礼貌，非性能考量。

**存档**：每个响应先原样落盘至 `data/raw/{game}/{page}.json`，再解析。支持 `--replay` 从存档重建数据库，不发起任何网络请求。此机制对第二阶段的 PDF 解析尤为重要——解析规则需反复调整，不应重复下载数千个 PDF。

**幂等性**：`INSERT ... ON CONFLICT DO UPDATE`。重复运行应产生零变更，此为可断言的测试条件。

### 错误处理

分三层，区别对待：

| 层级 | 策略 |
|---|---|
| 单页 HTTP 失败 | 重试 3 次（指数退避）；仍失败则中止该彩种，其余彩种继续。不做部分写入，避免产生"看似完整实则缺页"的数据 |
| 单条记录解析失败 | 记 warning 并跳过该条，不中断彩种。日志附期号与存档路径 |
| `winner_regions` 解析失败 | 仅跳过该表写入，`draws` 与 `prize_tiers` 照常入库。地区数据是附加品，不得拖垮主数据 |

运行结束打印每彩种的入库期数、跳过数与耗时。

## 分析与可视化

`src/lib/analysis/` 为纯函数模块，输入 db 连接与参数，输出结构化数据，不依赖 React，可脱离 UI 单独测试。

首批四个查询：

1. 号码出现频次（按彩种与日期区间）
2. 号码遗漏值（距上次开出的期数）
3. 销量与奖池时间序列
4. 一等奖中奖地区分布

页面用 Server Component 直接调用这些函数，图表用 Recharts。先实现一个彩种详情页（开奖列表 + 频次柱状图 + 销量走势）跑通全链路。

不预先设计彩票网站常见的复杂走势表——待实际使用中明确需求后再加。

## 测试策略

Vitest，按 TDD 推进：adapter 解析测试先于实现编写。

**Adapter 解析测试**（最重要）：以真实响应作 fixture，断言解析结果。必须覆盖的已知边界：

- 体彩金额 `"817,996,545.38"`（千分位 + 小数）与 `"46,937,518"`（千分位无小数）
- 福彩金额 `"87107772.70"`（带小数）与 `"583235682"`（纯整数）
- 双色球 `{"type":7,"typenum":"","typemoney":""}` 空串奖级——必须不写入
- 七乐彩 `{"type":1,"typenum":"0","typemoney":"0"}` 零注奖级——必须写入且为 0
- 快乐8 的字符串奖级 `"x10z10"` 与 20+ 个奖级
- 福彩 `content` 的各种写法：`"共0注"`、含"深圳"等计划单列市、结尾的"共N注"汇总需排除
- 号码分隔符差异：福彩逗号（`"02,13,14"`、3D 的 `"7,0,8"`）vs 体彩空格（`"03 07 12 14 26 05 11"`、排列3 的 `"5 1 5"`）
- 快乐8 的 20 个号码
- 大乐透追加奖级 `"一等奖(追加)"`

**数据库层测试**：内存 SQLite，验证 upsert 幂等——同批数据插入两次，第二次零变更。

**分析函数测试**：构造小数据集，手算预期值比对。

**冒烟测试**：打真实 API 拉一页，验证官方接口结构未变。默认跳过，`RUN_LIVE=1` 触发，不进常规测试流程。

## 阶段划分

**第一阶段**：6 个有 API 的彩种，完整走通采集 → 存储 → 分析 → 可视化。

**第二阶段**：排列5 与七星彩，新增 PDF adapter，复用既有存储与分析层。

## 明确不做的事

- 分省销量与分省各奖等明细（官方无此数据）
- 增量采集游标（全量重拉仅需一分多钟）
- 独立 API 服务层（本地单用户，Server Component 直读）
- 彩票网站式的复杂走势表（需求未明确前不做猜测性设计）
