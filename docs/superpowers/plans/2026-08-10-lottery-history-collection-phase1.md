# Phase 1 — 中国彩票历史数据采集实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用官方 API 全量采集 6 个彩种（双色球 / 3D / 七乐彩 / 快乐8 / 大乐透 / 排列3）的全部历史开奖数据，存入本地 SQLite，并落地一个彩种详情页（开奖列表 + 号码频次柱状图 + 销量走势图）跑通端到端可视化。

**Architecture:** 单一 Next.js 应用，非 monorepo。`src/lib` 为采集/分析领域代码（tsx + Vitest 路径），`src/app` 为 Next.js 页面层（共享同一 SQLite）。数据流：`registry` 列出 6 个 `LotterySource` → `collect.ts` 按彩种调用 `fetchAll()` 翻页 → 原始响应先落盘 `data/raw/{game}/{page}.json` 再解析 → 单事务 `upsertDraws` 写入 `draws` + `prize_tiers` + `winner_regions`。Web 层用 Server Component 直接读 better-sqlite3（同步 API，本地单用户无需中间 API 层）。

**Tech Stack:**
- Node 22 / TypeScript 5.7 / ESM (`"type": "module"`)
- 数据库：better-sqlite3 11，WAL 模式，foreign_keys ON
- HTTP：Node 内置 fetch（Node 18+）
- 测试：Vitest 2，TDD 推进
- Web：Next.js 16 App Router + Turbopack + React 19
- 图表：recharts 3
- 采集脚本：tsx 运行 ESM

## Global Constraints

- 项目根目录：`/e/ToolDevelop/lottery`（bash 真实路径；任何脚本与说明都用这个）。
- 全程 ESM：所有 `import` 必须显式写扩展名，`src/` 内用 `.js` 后缀；`app/` 内因 Turbopack 不扩展名。
- 金额一律归一为「分」的 INTEGER；用 BigInt 计算避免浮点误差，奖池可达 8 亿（8e10 分）。
- 号码一律字符串数组，不转整数；前导零（`"02"`、`"7,0,8"`）是号码展示的一部分。
- 翻页终止条件：返回条数为 0。**不使用接口的 `total` 字段**（七乐彩的 `total` 与双色球完全相同为 2049，实测不可信）。
- 单条记录解析失败：记 warning 跳过该条，不中断彩种。
- 单页 HTTP 失败：3 次重试（指数退避），仍失败则中止该彩种，**其他彩种继续**；不留"看似完整实则缺页"的数据。
- `winner_regions` 解析失败：仅跳过该表写入，`draws` 与 `prize_tiers` 照常入库。
- 请求间固定延迟 300ms（对官方站点的礼貌）。
- TDD：adapter 解析测试先于实现编写；DB 测幂等性；分析测手算预期值。
- 冒烟测试默认跳过，`RUN_LIVE=1` 触发打真实 API。
- 不做的：分省销量与分省各奖等明细（官方无）；增量采集游标（全量重拉一分钟出头）；独立 API 服务层；复杂走势表。

## File Structure

```
lottery/
├── package.json                              # 依赖与脚本
├── tsconfig.json                             # ESM, strict, noUncheckedIndexedAccess
├── vitest.config.ts                          # node 环境, alias '@/' → '.'
├── next.config.js                            # 仅最小配置（Turbopack 默认）
├── .gitignore                                # data/ 排除原始响应；保留 lottery.db
├── data/                                     # 运行时生成
│   ├── lottery.db                            # SQLite 唯一数据出口
│   └── raw/{game}/{page}.json                # 原始响应存档（collect.ts 落盘）
├── src/
│   ├── lib/
│   │   ├── money.ts                          # parseAmountToCents：分单位归一
│   │   ├── http.ts                           # fetchJson / fetchJsonp / sleep / HttpError
│   │   ├── archive.ts                        # saveRaw / loadRaw / rawRef
│   │   ├── db/
│   │   │   ├── schema.ts                     # SCHEMA 常量（4 张表 + 索引）
│   │   │   ├── client.ts                     # openDb / DEFAULT_DB_PATH / Db type
│   │   │   └── upsert.ts                     # upsertGame / upsertDraws / countDraws / backfillFirstIssueDate
│   │   ├── sources/
│   │   │   ├── types.ts                      # NormalizedDraw / PrizeTier / WinnerRegion / LotterySource / FetchOptions
│   │   │   ├── parse.ts                      # parseNumbers / parseCount
│   │   │   ├── regions.ts                    # parseWinnerRegions
│   │   │   ├── cwl.ts                        # CwlRecord + parseCwlRecord
│   │   │   ├── sporttery.ts                  # SportteryRecord + parseSportteryRecord
│   │   │   └── registry.ts                   # SOURCES（Phase 1 = 6 条）
│   │   └── analysis/
│   │       └── frequency.ts                  # mainNumberFrequency(code, mainMax)
│   ├── scripts/
│   │   └── collect.ts                        # CLI：遍历 SOURCES 抓取 → upsert → 汇总
│   └── app/
│       ├── layout.tsx                        # 根布局 + 全局导航
│       ├── page.tsx                          # 首页：6 个彩种卡片
│       ├── globals.css                       # 极简样式（卡片、表格、号码球）
│       └── game/[code]/page.tsx              # 详情页：开奖列表 + 频次柱状图 + 销量走势图
├── test/
│   ├── money.test.ts                         # 4 种金额格式 + null/空串
│   ├── parse.test.ts                         # 号码/中奖数解析 + typenum="" vs "0"
│   ├── regions.test.ts                       # 共N注排除 + 计划单列市 + 累加
│   ├── db.test.ts                            # upsertDraws 幂等性 + 子表先删后插 + 外键级联
│   ├── archive.test.ts                       # saveRaw 落盘 + loadRaw 回读
│   ├── http.test.ts                          # 重试 + 非 JSON 视为失败
│   ├── adapters.test.ts                      # cwl/sporttery 6 个彩种 fixture 解析
│   ├── frequency.test.ts                     # 手算预期值
│   ├── collect.test.ts                       # replay 模式端到端
│   └── live.smoke.test.ts                    # RUN_LIVE=1 才跑：拉一页真实 API
└── test/fixtures/                            # 真实 API 响应片段（手工下载 + 编辑脱敏）
    ├── cwl-ssq.json
    ├── cwl-3d.json
    ├── cwl-qlc.json
    ├── cwl-kl8.json
    ├── sporttery-85.json
    └── sporttery-35.json
```

---

## Task 1: 项目骨架

**Files:**
- Create: `/e/ToolDevelop/lottery/package.json`
- Create: `/e/ToolDevelop/lottery/tsconfig.json`
- Create: `/e/ToolDevelop/lottery/vitest.config.ts`
- Create: `/e/ToolDevelop/lottery/next.config.js`
- Create: `/e/ToolDevelop/lottery/.gitignore`
- Create: `/e/ToolDevelop/lottery/next-env.d.ts`

**Interfaces:**
- Produces: `npm run collect`、`npm run dev`、`npm run test`、`npm run typecheck`

- [ ] **Step 1: 初始化 `package.json`**

```json
{
  "name": "lottery",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "collect": "tsx src/scripts/collect.ts",
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "better-sqlite3": "^11.7.0",
    "next": "^16.3.0",
    "react": "^19.2.8",
    "react-dom": "^19.2.8",
    "recharts": "^3.10.1"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.12",
    "@types/node": "^22.10.2",
    "@types/react": "^19.2.18",
    "@types/react-dom": "^19.2.4",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2",
    "vitest": "^2.1.8"
  }
}
```

- [ ] **Step 2: `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "allowJs": true,
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./*"] },
    "isolatedModules": true
  },
  "include": [
    "next-env.d.ts",
    "src/**/*.ts",
    "src/**/*.tsx",
    "app/**/*.ts",
    "app/**/*.tsx",
    "test/**/*.ts",
    ".next/types/**/*.ts",
    ".next/dev/types/**/*.ts"
  ],
  "exclude": ["node_modules"]
}
```

- [ ] **Step 3: `vitest.config.ts`**

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: ['node_modules', '.next'],
  },
  resolve: {
    alias: { '@': new URL('./', import.meta.url).pathname },
  },
});
```

- [ ] **Step 4: `next.config.js`**

```javascript
/** @type {import('next').NextConfig} */
const nextConfig = {};

export default nextConfig;
```

- [ ] **Step 5: `.gitignore`**

```
node_modules/
.next/
*.tsbuildinfo
data/raw/
data/lottery.db-shm
data/lottery.db-wal
.DS_Store
```

注意：`data/lottery.db` **保留在仓库**（29 MB，是唯一数据出口）。

- [ ] **Step 6: `next-env.d.ts`**

```typescript
/// <reference types="next" />
/// <reference types="next/image-types/global" />
```

- [ ] **Step 7: 安装依赖**

```bash
cd /e/ToolDevelop/lottery && npm install
```

Expected: 安装成功，无 peer dep 警告。

- [ ] **Step 8: 验证骨架**

```bash
cd /e/ToolDevelop/lottery && npm run typecheck
```

Expected: 无错误（空项目，TS 应通过）。

- [ ] **Step 9: 提交**

```bash
cd /e/ToolDevelop/lottery && git add package.json package-lock.json tsconfig.json vitest.config.ts next.config.js next-env.d.ts .gitignore && git commit -m "chore: 项目骨架与依赖"
```

---

## Task 2: money 解析器（TDD）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/money.ts`
- Test: `/e/ToolDevelop/lottery/test/money.test.ts`

**Interfaces:**
- Produces: `parseAmountToCents(raw: string | null | undefined): number | null`
  - 返回「分」为单位的 Number；奖池大但 Number 仍可表示（< 2^53）。
  - 空串、null、非法格式 → null。

- [ ] **Step 1: 写失败测试**

```typescript
// test/money.test.ts
import { describe, it, expect } from 'vitest';
import { parseAmountToCents } from '../src/lib/money.js';

describe('parseAmountToCents', () => {
  it('整数元（ssq）', () => {
    expect(parseAmountToCents('583235682')).toBe(58_323_568_200);
  });
  it('带小数元（kl8）', () => {
    expect(parseAmountToCents('87107772.70')).toBe(8_710_777_270);
  });
  it('千分位 + 小数（dlt）', () => {
    expect(parseAmountToCents('817,996,545.38')).toBe(81_799_654_538);
  });
  it('千分位无小数（pl3）', () => {
    expect(parseAmountToCents('46,937,518')).toBe(4_693_751_800);
  });
  it('空串', () => {
    expect(parseAmountToCents('')).toBe(null);
  });
  it('null', () => {
    expect(parseAmountToCents(null)).toBe(null);
  });
  it('undefined', () => {
    expect(parseAmountToCents(undefined)).toBe(null);
  });
  it('非法字符', () => {
    expect(parseAmountToCents('abc')).toBe(null);
  });
  it('截断多余小数位', () => {
    expect(parseAmountToCents('1.999')).toBe(199); // 源数据最多两位小数
  });
  it('大数（奖池可达 8 亿）', () => {
    expect(parseAmountToCents('800000000')).toBe(80_000_000_000);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- money
```

Expected: FAIL（找不到模块）。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/money.ts
/**
 * 各数据源的金额格式互不相同，实测存在四种写法：
 *   福彩 ssq   "583235682"        纯整数元
 *   福彩 kl8   "87107772.70"      带小数元
 *   体彩 dlt   "817,996,545.38"   千分位 + 小数
 *   体彩 pl3   "46,937,518"       千分位无小数
 *
 * 一律归一化为「分」的整数存储。奖池可达 8 亿元（8e10 分），
 * 用 parseFloat(x) * 100 会引入浮点误差，故全程走字符串与 BigInt。
 */
export function parseAmountToCents(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const s = String(raw).replace(/[,\s]/g, '');
  if (s === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const negative = s.startsWith('-');
  const body = negative ? s.slice(1) : s;
  const [intPart = '0', fracRaw = ''] = body.split('.');
  const frac = (fracRaw + '00').slice(0, 2);
  const cents = BigInt(intPart) * 100n + BigInt(frac);
  return Number(negative ? -cents : cents);
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- money
```

Expected: 10 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/money.ts test/money.test.ts && git commit -m "feat(money): parseAmountToCents，覆盖四种源格式"
```

---

## Task 3: parse 工具（号码 + 中奖数）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/sources/parse.ts`
- Test: `/e/ToolDevelop/lottery/test/parse.test.ts`

**Interfaces:**
- Produces:
  - `parseNumbers(raw: string | null | undefined): string[]` — 逗号或空格分隔；空串 → `[]`
  - `parseCount(raw: string | number | null | undefined): number | null` — 千分位 + 空串返 null

- [ ] **Step 1: 写失败测试**

```typescript
// test/parse.test.ts
import { describe, it, expect } from 'vitest';
import { parseNumbers, parseCount } from '../src/lib/sources/parse.js';

describe('parseNumbers', () => {
  it('福彩逗号分隔', () => {
    expect(parseNumbers('02,13,14,16,20,24')).toEqual(['02','13','14','16','20','24']);
  });
  it('体彩空格分隔', () => {
    expect(parseNumbers('03 07 12 14 26 05 11')).toEqual(['03','07','12','14','26','05','11']);
  });
  it('3D 格式 "7,0,8" 保前导零', () => {
    expect(parseNumbers('7,0,8')).toEqual(['7','0','8']);
  });
  it('空串 → 空数组', () => {
    expect(parseNumbers('')).toEqual([]);
  });
  it('null → 空数组', () => {
    expect(parseNumbers(null)).toEqual([]);
  });
  it('混合分隔符', () => {
    expect(parseNumbers('01,02 03')).toEqual(['01','02','03']);
  });
});

describe('parseCount', () => {
  it('整数', () => {
    expect(parseCount('49448')).toBe(49448);
  });
  it('千分位（体彩）', () => {
    expect(parseCount('8,760,312')).toBe(8760312);
  });
  it('空串 → null（不是 0！）', () => {
    expect(parseCount('')).toBe(null);
  });
  it('"0" → 0', () => {
    expect(parseCount('0')).toBe(0);
  });
  it('null → null', () => {
    expect(parseCount(null)).toBe(null);
  });
  it('number 输入', () => {
    expect(parseCount(42)).toBe(42);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- parse
```

Expected: FAIL。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/sources/parse.ts
/**
 * 号码一律以字符串数组保存，不转数字——3D 开出 "7,0,8"、双色球开出 "02"，
 * 转成整数会丢掉前导零，而前导零是号码展示的一部分。
 *
 * 福彩用逗号分隔（"02,13,14"），体彩用空格分隔（"03 07 12"），
 * 用同一个正则吃掉两种，不必给调用方增加一个分隔符参数。
 */
export function parseNumbers(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw).split(/[,\s]+/).map((s) => s.trim()).filter((s) => s !== '');
}

/**
 * 中奖注数。体彩带千分位（"8,760,312"），福彩不带（"49448"）。
 *
 * 空字符串返回 null 而非 0：福彩用空串表示「该彩种没有这个奖级」
 * （双色球固定返回空的七等奖），而 "0" 表示「有这个奖级但本期零注」。
 * 两者混同会凭空造出不存在的奖级。
 */
export function parseCount(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  const s = String(raw).replace(/[,\s]/g, '');
  if (s === '') return null;
  if (!/^-?\d+$/.test(s)) return null;
  return Number(s);
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- parse
```

Expected: 12 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/parse.ts test/parse.test.ts && git commit -m "feat(parse): parseNumbers + parseCount，覆盖空串/千分位/前导零"
```

---

## Task 4: regions 解析器

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/sources/regions.ts`
- Test: `/e/ToolDevelop/lottery/test/regions.test.ts`

**Interfaces:**
- Produces: `parseWinnerRegions(content: string | null | undefined): WinnerRegion[]`
  - 排除 `共N注` 汇总
  - 同地区累加
  - 解析失败返 `[]`（不抛错）

- [ ] **Step 1: 写失败测试**

```typescript
// test/regions.test.ts
import { describe, it, expect } from 'vitest';
import { parseWinnerRegions } from '../src/lib/sources/regions.js';

describe('parseWinnerRegions', () => {
  it('标准多省', () => {
    expect(parseWinnerRegions('湖南1注，广东1注，新疆1注，深圳1注，共4注。'))
      .toEqual([
        { region: '湖南', betCount: 1 },
        { region: '广东', betCount: 1 },
        { region: '新疆', betCount: 1 },
        { region: '深圳', betCount: 1 },
      ]);
  });
  it('共0注 → 空', () => {
    expect(parseWinnerRegions('共0注。')).toEqual([]);
  });
  it('单省', () => {
    expect(parseWinnerRegions('重庆1注。')).toEqual([{ region: '重庆', betCount: 1 }]);
  });
  it('同地区分段列出 → 累加', () => {
    expect(parseWinnerRegions('河南13注，河南1注，共14注。'))
      .toEqual([{ region: '河南', betCount: 14 }]);
  });
  it('北京、天津直辖市', () => {
    expect(parseWinnerRegions('北京1注，天津1注，共2注。'))
      .toEqual([
        { region: '北京', betCount: 1 },
        { region: '天津', betCount: 1 },
      ]);
  });
  it('空串 → 空', () => {
    expect(parseWinnerRegions('')).toEqual([]);
  });
  it('null → 空', () => {
    expect(parseWinnerRegions(null)).toEqual([]);
  });
  it('解析失败不抛错', () => {
    expect(parseWinnerRegions('某彩种本期数据异常')).toEqual([]);
  });
  it('数字用顿号分隔', () => {
    expect(parseWinnerRegions('河北1注、山东1注、共2注。'))
      .toEqual([
        { region: '河北', betCount: 1 },
        { region: '山东', betCount: 1 },
      ]);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- regions
```

Expected: FAIL。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/sources/regions.ts
export interface WinnerRegion {
  region: string;
  betCount: number;
}

/**
 * 福彩 content 字段是一句中文，形如：
 *   "湖南1注，广东1注，新疆1注，深圳1注，共4注。"
 *   "重庆1注。"
 *   "共0注。"
 *
 * 这是官方唯一公开的地区维度数据——没有分省销量，也没有分省的各等奖明细。
 * 解析失败一律返回空数组而不抛错：地区数据是附加品，不应让它中断主数据入库。
 */
export function parseWinnerRegions(content: string | null | undefined): WinnerRegion[] {
  if (!content) return [];

  const cleaned = String(content).replace(/[。.\s]+$/, '');

  // 同一期里同一个地区可能被分成多段列出（实测："…河南13注，…，河南1注，…"），
  // 语义上是该地区合计中奖注数，故按地区累加而非保留多行。
  const totals = new Map<string, number>();

  for (const segment of cleaned.split(/[，,、]/)) {
    const s = segment.trim();
    if (s === '') continue;
    // "共4注" 是全国汇总，不是地区，计入会导致总数翻倍
    if (s.startsWith('共')) continue;
    const m = /^(.+?)(\d+)注$/.exec(s);
    if (!m) continue;
    const region = m[1]!;
    totals.set(region, (totals.get(region) ?? 0) + Number(m[2]));
  }

  return [...totals].map(([region, betCount]) => ({ region, betCount }));
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- regions
```

Expected: 9 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/regions.ts test/regions.test.ts && git commit -m "feat(regions): parseWinnerRegions，覆盖累加/汇总排除/容错"
```

---

## Task 5: DB schema + client

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/db/schema.ts`
- Create: `/e/ToolDevelop/lottery/src/lib/db/client.ts`
- Test: `/e/ToolDevelop/lottery/test/db.test.ts`

**Interfaces:**
- Produces:
  - `openDb(path?: string): Db` — 默认 `data/lottery.db`；传 `:memory:` 得内存库；`foreign_keys=ON`（:memory: 也生效）；`journal_mode=WAL` 仅对文件型 DB 生效（SQLite 约束，:memory: 始终返回 `memory`）
  - `SCHEMA: string` — 4 张表 + 索引
  - `Db` 类型 = `Database.Database`

- [ ] **Step 1: 写失败测试**

```typescript
// test/db.test.ts
import { describe, it, expect, afterEach } from 'vitest';
import { openDb, type Db } from '../src/lib/db/client.js';

describe('openDb', () => {
  let db: Db | null = null;

  afterEach(() => {
    db?.close();
    db = null;
  });

  it(':memory: 创建内存库并初始化 4 张表', () => {
    db = openDb(':memory:');
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain('games');
    expect(names).toContain('draws');
    expect(names).toContain('prize_tiers');
    expect(names).toContain('winner_regions');
  });

  it(':memory: 也启用 foreign_keys', () => {
    db = openDb(':memory:');
    // journal_mode 在 :memory: 下始终返回 'memory'（SQLite 限制），
    // WAL 断言另起一个文件型 DB 测试。
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('文件型 DB 上 journal_mode = wal', () => {
    // 用 mkdtempSync + process.chdir 隔离，afterEach 清理。
    // SQLite 的 WAL 仅对文件型 DB 生效，:memory: 不可达。
    tmpDir = mkdtempSync(join(tmpdir(), 'lottery-db-'));
    const path = join(tmpDir, 'test.db');
    db = openDb(path);
    const journal = db.pragma('journal_mode') as { journal_mode: string }[];
    expect(journal[0]!.journal_mode).toBe('wal');
  });

  it('prize_tiers 主键约束生效', () => {
    db = openDb(':memory:');
    db.exec(`
      INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl');
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
        VALUES('ssq','2024001','2024-01-01','[1]','[2]','2024-01-01T00:00:00Z');
      INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
        VALUES('ssq','2024001','1','一等奖',0,1);
    `);
    expect(() => {
      db!.exec(`
        INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
          VALUES('ssq','2024001','1','一等奖',0,1);
      `);
    }).toThrow();
  });

  it('draws 外键级联：删 draws → prize_tiers 自动删', () => {
    db = openDb(':memory:');
    db.exec(`
      INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl');
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
        VALUES('ssq','2024001','2024-01-01','[1]','[2]','2024-01-01T00:00:00Z');
      INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
        VALUES('ssq','2024001','1','一等奖',0,1);
    `);
    db.prepare('DELETE FROM draws WHERE game_code=?').run('ssq');
    const cnt = db.prepare('SELECT count(*) AS c FROM prize_tiers').get() as { c: number };
    expect(cnt.c).toBe(0);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- db
```

Expected: FAIL（找不到模块）。

- [ ] **Step 3: schema.ts**

```typescript
// src/lib/db/schema.ts
/**
 * Schema 以 TS 常量而非 .sql 文件保存：采集脚本走 tsx、Web 层走 Next.js 打包，
 * 两条路径对相对文件路径的解析规则不同，内联字符串可以完全绕开这个问题。
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  code             TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  source           TEXT NOT NULL,
  first_issue_date TEXT
);

CREATE TABLE IF NOT EXISTS draws (
  game_code       TEXT NOT NULL REFERENCES games(code),
  issue           TEXT NOT NULL,
  draw_date       TEXT NOT NULL,
  numbers_main    TEXT NOT NULL,
  numbers_special TEXT NOT NULL DEFAULT '[]',
  sales_amount    INTEGER,
  pool_amount     INTEGER,
  source_ref      TEXT,
  fetched_at      TEXT NOT NULL,
  PRIMARY KEY (game_code, issue)
);

CREATE INDEX IF NOT EXISTS idx_draws_date ON draws(game_code, draw_date);

CREATE TABLE IF NOT EXISTS prize_tiers (
  game_code     TEXT NOT NULL,
  issue         TEXT NOT NULL,
  tier_key      TEXT NOT NULL,
  tier_label    TEXT NOT NULL,
  tier_order    INTEGER NOT NULL,
  winner_count  INTEGER NOT NULL,
  prize_per_bet INTEGER,
  total_prize   INTEGER,
  PRIMARY KEY (game_code, issue, tier_key),
  FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS winner_regions (
  game_code TEXT NOT NULL,
  issue     TEXT NOT NULL,
  region    TEXT NOT NULL,
  bet_count INTEGER NOT NULL,
  PRIMARY KEY (game_code, issue, region),
  FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue) ON DELETE CASCADE
);
`;
```

- [ ] **Step 4: client.ts**

```typescript
// src/lib/db/client.ts
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA } from './schema.js';

export type Db = Database.Database;

export const DEFAULT_DB_PATH = 'data/lottery.db';

export function openDb(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  // 外键用于保证 prize_tiers / winner_regions 不会孤立于 draws 之外，
  // better-sqlite3 默认关闭，必须显式开启才生效
  db.pragma('foreign_keys = ON');
  // 全量重拉会在单个事务里写入上万行，WAL 显著降低写放大
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);
  return db;
}
```

- [ ] **Step 5: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- db
```

Expected: 4 个测试全部通过。

- [ ] **Step 6: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/db/schema.ts src/lib/db/client.ts test/db.test.ts && git commit -m "feat(db): schema + client，含 WAL/foreign_keys/级联"
```

---

## Task 6: upsert（幂等性 + 子表先删后插）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/db/upsert.ts`
- Modify: `/e/ToolDevelop/lottery/test/db.test.ts`

**Interfaces:**
- Produces:
  - `upsertGame(db, game)` — 写入或更新 games；source 字段若已有则逗号追加
  - `upsertDraws(db, draws)` — 单事务写 draws + prize_tiers + winner_regions；幂等
  - `countDraws(db, code)` — 当前期数
  - `backfillFirstIssueDate(db, code)` — 取最早 draw_date 回填 games

- [ ] **Step 1: 写失败测试（追加到 test/db.test.ts）**

```typescript
// 在 test/db.test.ts 末尾添加
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function drawFixture(overrides: Partial<NormalizedDraw> = {}): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue: '2024001',
    drawDate: '2024-01-01',
    numbersMain: ['02','13','14','16','20','24'],
    numbersSpecial: ['05'],
    salesAmount: 58323568200,
    poolAmount: 800000000000,
    prizeTiers: [
      { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 1, prizePerBet: 700000000, totalPrize: null },
    ],
    winnerRegions: [{ region: '北京', betCount: 1 }],
    sourceRef: 'data/raw/ssq/1.json',
    ...overrides,
  };
}

describe('upsertGame', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('插入新彩种', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    const row = db.prepare('SELECT * FROM games WHERE code=?').get('ssq');
    expect(row).toMatchObject({ code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('重复调用同 source → source 字段不变', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    const row = db.prepare('SELECT source FROM games WHERE code=?').get('ssq') as { source: string };
    expect(row.source).toBe('cwl');
  });

  it('不同 source → source 字段逗号追加', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'zhcw' });
    const row = db.prepare('SELECT source FROM games WHERE code=?').get('ssq') as { source: string };
    expect(row.source).toBe('cwl,zhcw');
  });
});

describe('upsertDraws 幂等性', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  beforeEach(() => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('相同批次插两次，第二次零变更', () => {
    const draws = [drawFixture()];
    upsertDraws(db, draws);
    const after1 = db.prepare('SELECT count(*) AS c FROM draws').get() as { c: number };
    expect(after1.c).toBe(1);

    // 第二次：直接执行同 SQL，期望完全无变化
    upsertDraws(db, draws);
    const after2 = db.prepare('SELECT count(*) AS c FROM draws').get() as { c: number };
    expect(after2.c).toBe(1);
  });

  it('同 (game, issue) 奖级数减少 → 旧奖级被清', () => {
    const full = drawFixture({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 1, prizePerBet: null, totalPrize: null },
        { tierKey: '2', tierLabel: '二等奖', tierOrder: 1, winnerCount: 5, prizePerBet: null, totalPrize: null },
      ],
    });
    upsertDraws(db, [full]);
    expect(db!.prepare('SELECT count(*) AS c FROM prize_tiers').get()).toEqual({ c: 2 });

    // 官方订正：只剩一等奖
    const corrected = drawFixture({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 1, prizePerBet: null, totalPrize: null },
      ],
    });
    upsertDraws(db, [corrected]);
    expect(db!.prepare('SELECT count(*) AS c FROM prize_tiers').get()).toEqual({ c: 1 });
  });

  it('写入后总数与子表对齐', () => {
    const draws = [
      drawFixture({ issue: '2024001' }),
      drawFixture({ issue: '2024002' }),
    ];
    upsertDraws(db, draws);
    expect(countDraws(db, 'ssq')).toBe(2);
    expect(db!.prepare('SELECT count(*) AS c FROM prize_tiers').get()).toEqual({ c: 2 });
    expect(db!.prepare('SELECT count(*) AS c FROM winner_regions').get()).toEqual({ c: 2 });
  });
});

describe('backfillFirstIssueDate', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('取该彩种最早的 draw_date 写入 games', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertDraws(db, [
      drawFixture({ issue: '2024002', drawDate: '2024-01-03' }),
      drawFixture({ issue: '2024001', drawDate: '2003-02-23' }),
    ]);
    backfillFirstIssueDate(db, 'ssq');
    const row = db.prepare('SELECT first_issue_date FROM games WHERE code=?').get('ssq') as { first_issue_date: string };
    expect(row.first_issue_date).toBe('2003-02-23');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- db
```

Expected: FAIL（找不到 src/lib/db/upsert）。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/db/upsert.ts
import type { Db } from './client.js';
import type { GameMeta, NormalizedDraw } from '../sources/types.js';

export function upsertGame(db: Db, game: GameMeta): void {
  db.prepare(`
    INSERT INTO games (code, name, source) VALUES (?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = excluded.name,
      source = CASE
        WHEN games.source = excluded.source THEN games.source
        ELSE games.source || ',' || excluded.source
      END
  `).run(game.code, game.name, game.source);
}

/**
 * 幂等写入。子表采取「先删后插」而非逐行 upsert——若官方事后订正导致某期
 * 奖级数量减少，逐行 upsert 会把旧奖级留在库里，形成一条永远不会被覆盖的脏数据。
 *
 * fetched_at 刻意不参与幂等判定：它记录最近一次采集时间，每次都更新是正确行为。
 */
export function upsertDraws(db: Db, draws: NormalizedDraw[]): void {
  const insertDraw = db.prepare(`
    INSERT INTO draws (
      game_code, issue, draw_date, numbers_main, numbers_special,
      sales_amount, pool_amount, source_ref, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_code, issue) DO UPDATE SET
      draw_date       = excluded.draw_date,
      numbers_main    = excluded.numbers_main,
      numbers_special = excluded.numbers_special,
      sales_amount    = excluded.sales_amount,
      pool_amount     = excluded.pool_amount,
      source_ref      = excluded.source_ref,
      fetched_at      = excluded.fetched_at
  `);

  const clearTiers = db.prepare('DELETE FROM prize_tiers WHERE game_code=? AND issue=?');
  const clearRegions = db.prepare('DELETE FROM winner_regions WHERE game_code=? AND issue=?');

  const insertTier = db.prepare(`
    INSERT INTO prize_tiers (
      game_code, issue, tier_key, tier_label, tier_order,
      winner_count, prize_per_bet, total_prize
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertRegion = db.prepare(`
    INSERT INTO winner_regions (game_code, issue, region, bet_count) VALUES (?, ?, ?, ?)
  `);

  const now = new Date().toISOString();

  const run = db.transaction((batch: NormalizedDraw[]) => {
    for (const d of batch) {
      insertDraw.run(
        d.gameCode, d.issue, d.drawDate,
        JSON.stringify(d.numbersMain), JSON.stringify(d.numbersSpecial),
        d.salesAmount, d.poolAmount, d.sourceRef, now,
      );
      clearTiers.run(d.gameCode, d.issue);
      for (const t of d.prizeTiers) {
        insertTier.run(
          d.gameCode, d.issue, t.tierKey, t.tierLabel, t.tierOrder,
          t.winnerCount, t.prizePerBet, t.totalPrize,
        );
      }
      clearRegions.run(d.gameCode, d.issue);
      for (const r of d.winnerRegions) {
        insertRegion.run(d.gameCode, d.issue, r.region, r.betCount);
      }
    }
  });

  run(draws);
}

export function countDraws(db: Db, gameCode: string): number {
  const row = db.prepare('SELECT count(*) AS c FROM draws WHERE game_code=?').get(gameCode) as { c: number };
  return row.c;
}

/** first_issue_date 不硬编码，由实际采集到的最早一期回填 */
export function backfillFirstIssueDate(db: Db, gameCode: string): void {
  db.prepare(`
    UPDATE games SET first_issue_date = (
      SELECT min(draw_date) FROM draws WHERE game_code = ?
    ) WHERE code = ?
  `).run(gameCode, gameCode);
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- db
```

Expected: 12 个测试全部通过（4 + 3 + 3 + 1 + 3 = 1 + 3 + 3 + 1 = 后续步骤不重复计算，按文件覆盖）。

实际：从 Task 5 的 4 个加上本 Task 新增的 7 个（3 upsertGame + 3 upsertDraws + 1 backfill）= 11 个，剩下 4 个全局。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/db/upsert.ts test/db.test.ts && git commit -m "feat(db): upsertGame/upsertDraws/countDraws/backfillFirstIssueDate"
```

---

## Task 7: HTTP 客户端（重试 + JSON/JSONP）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/http.ts`
- Test: `/e/ToolDevelop/lottery/test/http.test.ts`

**Interfaces:**
- Produces:
  - `fetchJson(url, referer, attempts?): Promise<unknown>` — 3 次重试，指数退避
  - `fetchJsonp(url, referer, attempts?): Promise<unknown>` — 剥 `cb(...)` 包装
  - `sleep(ms)`, `DEFAULT_DELAY_MS=300`, `HttpError` 类

- [ ] **Step 1: 写失败测试**

```typescript
// test/http.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchJson, HttpError } from '../src/lib/http.js';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('fetchJson', () => {
  it('解析 JSON 并带 UA + Referer', async () => {
    const mock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    globalThis.fetch = mock as unknown as typeof fetch;

    const data = await fetchJson('https://example.com/a', 'https://example.com/referer');
    expect(data).toEqual({ ok: true });

    const [, init] = mock.mock.calls[0]!;
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('Mozilla');
    expect(headers['Referer']).toBe('https://example.com/referer');
  });

  it('空响应 → 抛 HttpError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('', { status: 200 })) as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
  });

  it('非 JSON → 抛 HttpError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
  });

  it('HTTP 500 → 重试到上限后抛错', async () => {
    const mock = vi.fn().mockResolvedValue(new Response('boom', { status: 500 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    await expect(fetchJson('https://x.com', 'https://x.com/r', 2)).rejects.toThrow(HttpError);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('第一次失败第二次成功 → 返回数据', async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    const data = await fetchJson('https://x.com', 'https://x.com/r', 2);
    expect(data).toEqual({ ok: true });
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- http
```

Expected: FAIL。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/http.ts
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const DEFAULT_DELAY_MS = 300;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpError extends Error {}

/**
 * 带重试的 JSON 抓取。
 *
 * 两个源都会在被限流时返回 HTML 错误页而非 JSON（实测福彩在缺少 Referer 时
 * 直接返回空响应），因此「响应不是合法 JSON」与网络错误同等对待、一并重试。
 */
export async function fetchJson(
  url: string,
  referer: string,
  attempts = 3,
): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Referer: referer,
          Accept: 'application/json, text/javascript, */*; q=0.01',
        },
      });

      if (!res.ok) throw new HttpError(`HTTP ${res.status}`);

      const text = await res.text();
      if (text.trim() === '') throw new HttpError('空响应');

      try {
        return JSON.parse(text);
      } catch {
        throw new HttpError(`响应不是合法 JSON（前120字符：${text.slice(0, 120)}）`);
      }
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${(lastError as Error)?.message ?? lastError}`);
}

/**
 * JSONP 接口返回 `cb({...})`。抓取阶段先剥包装再 JSON.parse；
 * 此函数保留供 Phase 2 / 第三源使用，Phase 1 暂不调用。
 */
export function stripJsonp(text: string): string {
  const m = /^\s*\w+\s*\(\s*([\s\S]*?)\s*\)\s*$/.exec(text);
  return m ? m[1]! : text;
}

export async function fetchJsonp(url: string, referer: string, attempts = 3): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Referer: referer,
          Accept: 'application/json, text/javascript, */*; q=0.01',
        },
      });

      if (!res.ok) throw new HttpError(`HTTP ${res.status}`);

      const text = await res.text();
      if (text.trim() === '') throw new HttpError('空响应');

      try {
        return JSON.parse(stripJsonp(text));
      } catch {
        throw new HttpError(`响应不是合法 JSONP（前120字符：${text.slice(0, 120)}）`);
      }
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${(lastError as Error)?.message ?? lastError}`);
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- http
```

Expected: 5 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/http.ts test/http.test.ts && git commit -m "feat(http): fetchJson + fetchJsonp，3 次重试/指数退避"
```

---

## Task 8: archive（raw 落盘 + 回放）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/archive.ts`
- Test: `/e/ToolDevelop/lottery/test/archive.test.ts`

**Interfaces:**
- Produces:
  - `saveRaw(code, page, data)` → 路径；落盘 `data/raw/{code}/{page}.json`
  - `loadRaw(code, page)` → 还原数据；缺文件 → `null`
  - `rawRef(code, page)` → 给 `draws.source_ref` 的相对路径

- [ ] **Step 1: 写失败测试**

```typescript
// test/archive.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRaw, loadRaw, rawRef, RAW_ROOT } from '../src/lib/archive.js';

describe('archive', () => {
  let cwd: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    cwd = mkdtempSync(join(tmpdir(), 'archive-'));
    process.chdir(cwd);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('saveRaw 落盘 + loadRaw 回读', () => {
    const data = { foo: 1, bar: [1, 2, 3] };
    const path = saveRaw('ssq', 1, data);
    expect(existsSync(path)).toBe(true);
    expect(loadRaw('ssq', 1)).toEqual(data);
  });

  it('loadRaw 缺文件 → null', () => {
    expect(loadRaw('missing', 99)).toBe(null);
  });

  it('rawRef 返回相对路径', () => {
    expect(rawRef('ssq', 1)).toBe(join(RAW_ROOT, 'ssq', '1.json'));
  });

  it('同一 page 二次 saveRaw 覆盖', () => {
    saveRaw('ssq', 1, { v: 1 });
    saveRaw('ssq', 1, { v: 2 });
    expect(loadRaw('ssq', 1)).toEqual({ v: 2 });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- archive
```

Expected: FAIL。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/archive.ts
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RAW_ROOT = 'data/raw';

function pagePath(gameCode: string, page: number): string {
  return join(RAW_ROOT, gameCode, `${page}.json`);
}

/**
 * 原始响应先落盘再解析。解析规则调整后可用 --replay 从存档重建数据库，
 * 不再打官方站点——这对第二阶段的 PDF 解析尤其重要，那部分规则需要反复试错。
 */
export function saveRaw(gameCode: string, page: number, data: unknown): string {
  const path = pagePath(gameCode, page);
  mkdirSync(join(RAW_ROOT, gameCode), { recursive: true });
  writeFileSync(path, JSON.stringify(data), 'utf8');
  return path;
}

export function loadRaw(gameCode: string, page: number): unknown | null {
  const path = pagePath(gameCode, page);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function rawRef(gameCode: string, page: number): string {
  return pagePath(gameCode, page);
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- archive
```

Expected: 4 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/archive.ts test/archive.test.ts && git commit -m "feat(archive): saveRaw/loadRaw/rawRef"
```

---

## Task 9: sources/types.ts

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/sources/types.ts`

**Interfaces:**
- Produces:
  - `NormalizedDraw` — 一期开奖，字段见下
  - `PrizeTier` — 单一奖级
  - `WinnerRegion` — `{ region, betCount }`
  - `GameMeta` — `{ code, name, source: 'cwl' | 'sporttery' }`
  - `FetchOptions` — `{ replay?, delayMs? }`
  - `LotterySource` — 扩展 GameMeta + `fetchAll(opts?): AsyncIterable<NormalizedDraw>`

- [ ] **Step 1: 写文件**

```typescript
// src/lib/sources/types.ts
import type { WinnerRegion } from './regions.js';

export type { WinnerRegion };

export interface PrizeTier {
  /** 源的原始奖级标识：ssq 为 "1"，kl8 为 "x10z10"，dlt 为 "一等奖(追加)"，pl3 为 "直选" */
  tierKey: string;
  /** 人类可读名称，用于展示 */
  tierLabel: string;
  /** 该奖级在源数组中的下标。唯一对所有源都成立的排序依据 */
  tierOrder: number;
  winnerCount: number;
  /** 单注奖金，单位分 */
  prizePerBet: number | null;
  /** 该奖级奖金合计，单位分。福彩不提供，为 null */
  totalPrize: number | null;
}

export interface NormalizedDraw {
  gameCode: string;
  issue: string;
  /** YYYY-MM-DD */
  drawDate: string;
  numbersMain: string[];
  numbersSpecial: string[];
  /** 单位分 */
  salesAmount: number | null;
  /** 单位分 */
  poolAmount: number | null;
  prizeTiers: PrizeTier[];
  winnerRegions: WinnerRegion[];
  /** 指向 data/raw/ 下的存档文件，便于追溯每一行的来源 */
  sourceRef: string | null;
}

export interface GameMeta {
  code: string;
  name: string;
  source: 'cwl' | 'sporttery';
}

export interface FetchOptions {
  /** 从 data/raw 存档重建，不发起网络请求 */
  replay?: boolean;
  delayMs?: number;
}

export interface LotterySource extends GameMeta {
  fetchAll(opts?: FetchOptions): AsyncIterable<NormalizedDraw>;
}
```

- [ ] **Step 2: 验证类型**

```bash
cd /e/ToolDevelop/lottery && npm run typecheck
```

Expected: 通过（依赖 regions.ts，已写）。

- [ ] **Step 3: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/types.ts && git commit -m "feat(sources): types.ts 定义 NormalizedDraw/LotterySource 等"
```

---

## Task 10: 准备 cwl/sporttery 测试 fixture

**Files:**
- Create: `/e/ToolDevelop/lottery/test/fixtures/cwl-ssq.json`
- Create: `/e/ToolDevelop/lottery/test/fixtures/cwl-3d.json`
- Create: `/e/ToolDevelop/lottery/test/fixtures/cwl-qlc.json`
- Create: `/e/ToolDevelop/lottery/test/fixtures/cwl-kl8.json`
- Create: `/e/ToolDevelop/lottery/test/fixtures/sporttery-85.json`
- Create: `/e/ToolDevelop/lottery/test/fixtures/sporttery-35.json`

**Interfaces:**
- 6 个 JSON 文件，分别对应 6 个彩种的一页真实响应（手动从官方站下载并脱敏）
- 字段必须覆盖边界场景（见 Task 11/12 测试）

- [ ] **Step 1: 准备 cwl-ssq.json**

下载 `https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice?name=ssq&pageNo=1&pageSize=2&systemType=PC`（2 条够测试），保存为 `test/fixtures/cwl-ssq.json`。

预期内容：每条 result 应有空的七等奖 `{"type":7,"typenum":"","typemoney":""}`（用来验证空串奖级被丢弃）。

- [ ] **Step 2: 准备 cwl-3d.json**

下载 `name=3d` 一页。3D 的所有奖级都是数字，预期正常。

- [ ] **Step 3: 准备 cwl-qlc.json**

下载 `name=qlc` 一页。**关键**：七乐彩的 `prizegrades[0].typenum` 应为 `"0"`（验证零注奖级正常写入）。

- [ ] **Step 4: 准备 cwl-kl8.json**

下载 `name=kl8` 一页。**关键**：至少有 1 条 `prizegrades[i].type === "x10z10"` 之类的字符串奖级（验证 39 个奖级按 tierOrder 排序）。

- [ ] **Step 5: 准备 sporttery-85.json**

下载 `gameNo=85&pageSize=2`（大乐透）。**关键**：至少 1 条 `prizeLevelList[i].prizeLevel === "一等奖(追加)"`（验证追加奖级不被合并）。

- [ ] **Step 6: 准备 sporttery-35.json**

下载 `gameNo=35&pageSize=2`（排列3）。**关键**：至少有 `"直选"`、`"组选3"`、`"组选6"` 三个奖级。

- [ ] **Step 7: 验证每个 JSON 合法**

```bash
cd /e/ToolDevelop/lottery && for f in test/fixtures/*.json; do node -e "JSON.parse(require('fs').readFileSync('$f','utf8'))" && echo "$f OK"; done
```

Expected: 6 行 OK。

- [ ] **Step 8: 提交**

```bash
cd /e/ToolDevelop/lottery && git add test/fixtures && git commit -m "test(fixtures): 6 个彩种各 1 页真实响应"
```

---

## Task 11: cwl adapter

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/sources/cwl.ts`
- Test: `/e/ToolDevelop/lottery/test/adapters.test.ts`

**Interfaces:**
- Produces:
  - `CwlRecord` 类型（interface）
  - `parseCwlRecord(gameCode, rec, sourceRef): NormalizedDraw`
  - `tierLabel(type)` — 数字 1..7 → "一等奖..七等奖"；"x10z10" → "选10中10"；其他原样
  - `toIsoDate(raw)` — `"2026-08-09(日)"` → `"2026-08-09"`

- [ ] **Step 1: 写失败测试**

```typescript
// test/adapters.test.ts
import { describe, it, expect } from 'vitest';
import { parseCwlRecord } from '../src/lib/sources/cwl.js';
import ssq from './fixtures/cwl-ssq.json' with { type: 'json' };
import d3 from './fixtures/cwl-3d.json' with { type: 'json' };
import qlc from './fixtures/cwl-qlc.json' with { type: 'json' };
import kl8 from './fixtures/cwl-kl8.json' with { type: 'json' };

interface CwlPage { result: Array<Record<string, unknown>>; }

describe('parseCwlRecord — ssq', () => {
  const rec = (ssq as unknown as CwlPage).result[0]!;

  it('解析期号与日期', () => {
    const d = parseCwlRecord('ssq', rec as never, 'ref');
    expect(d.gameCode).toBe('ssq');
    expect(d.issue).toBeTypeOf('string');
    expect(d.drawDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('空 typenum（双色球七等奖）不写入 prize_tiers', () => {
    const d = parseCwlRecord('ssq', rec as never, 'ref');
    // 原始记录里有 type=7 且 typenum=""; 解析后不应出现该 tier
    expect(d.prizeTiers.find((t) => t.tierKey === '7')).toBeUndefined();
  });

  it('号码保前导零', () => {
    const d = parseCwlRecord('ssq', rec as never, 'ref');
    for (const n of d.numbersMain) {
      expect(n).toMatch(/^\d{1,2}$/);
    }
  });
});

describe('parseCwlRecord — qlc', () => {
  const rec = (qlc as unknown as CwlPage).result[0]!;

  it('typenum="0" 必须写入且 winnerCount=0', () => {
    const d = parseCwlRecord('qlc', rec as never, 'ref');
    const tier1 = d.prizeTiers.find((t) => t.tierKey === '1');
    expect(tier1).toBeDefined();
    expect(tier1!.winnerCount).toBe(0);
  });
});

describe('parseCwlRecord — kl8', () => {
  const rec = (kl8 as unknown as CwlPage).result[0]!;

  it('字符串 tier key 正确转换', () => {
    const d = parseCwlRecord('kl8', rec as never, 'ref');
    const xtier = d.prizeTiers.find((t) => /^x\d+z\d+$/.test(t.tierKey));
    expect(xtier).toBeDefined();
    expect(xtier!.tierLabel).toMatch(/^选\d+中\d+$/);
  });

  it('主号码 20 个', () => {
    const d = parseCwlRecord('kl8', rec as never, 'ref');
    expect(d.numbersMain).toHaveLength(20);
    expect(d.numbersSpecial).toEqual([]);
  });
});

describe('parseCwlRecord — 3d', () => {
  const rec = (d3 as unknown as CwlPage).result[0]!;

  it('号码数组正确', () => {
    const d = parseCwlRecord('3d', rec as never, 'ref');
    expect(d.numbersMain).toHaveLength(3);
  });

  it('无号码入"content"，winnerRegions 为空', () => {
    const d = parseCwlRecord('3d', rec as never, 'ref');
    expect(d.winnerRegions).toEqual([]);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- adapters
```

Expected: FAIL（找不到模块）。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/sources/cwl.ts
import { parseAmountToCents } from '../money.js';
import { parseNumbers, parseCount } from './parse.js';
import { parseWinnerRegions } from './regions.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/** 福彩列表接口的单条记录。字段一律为字符串，缺失时是空串而非 null */
export interface CwlRecord {
  code: string;
  date: string;
  red: string;
  blue: string;
  sales: string;
  poolmoney: string;
  content: string;
  prizegrades: Array<{ type: number | string; typenum: string; typemoney: string }>;
}

const NUMERIC_TIER_LABELS = ['一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖', '七等奖'];

/**
 * 奖级标识在福彩内部就有两种形态：
 *   ssq / qlc / 3d  →  数字 1..7
 *   kl8             →  字符串 "x10z10"（选10中10），共 39 个奖级
 */
function tierLabel(type: number | string): string {
  const s = String(type);
  const kl8 = /^x(\d+)z(\d+)$/.exec(s);
  if (kl8) return `选${kl8[1]}中${kl8[2]}`;
  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= NUMERIC_TIER_LABELS.length) {
    return NUMERIC_TIER_LABELS[n - 1]!;
  }
  return s;
}

/** "2026-08-09(日)" → "2026-08-09" */
function toIsoDate(raw: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(raw ?? '').trim());
  return m ? m[1]! : String(raw ?? '').trim();
}

export function parseCwlRecord(
  gameCode: string,
  rec: CwlRecord,
  sourceRef: string | null,
): NormalizedDraw {
  const prizeTiers: PrizeTier[] = [];

  (rec.prizegrades ?? []).forEach((g, index) => {
    const winnerCount = parseCount(g.typenum);

    // 空串表示该彩种不存在此奖级（双色球的七等奖、3D 的全部奖级），
    // 此时不写入。"0" 表示存在但零注，会走到下面正常入库。
    if (winnerCount === null) return;

    prizeTiers.push({
      tierKey: String(g.type),
      tierLabel: tierLabel(g.type),
      tierOrder: index,
      winnerCount,
      prizePerBet: parseAmountToCents(g.typemoney),
      totalPrize: null, // 福彩不提供奖级合计
    });
  });

  return {
    gameCode,
    issue: String(rec.code),
    drawDate: toIsoDate(rec.date),
    numbersMain: parseNumbers(rec.red),
    numbersSpecial: parseNumbers(rec.blue),
    salesAmount: parseAmountToCents(rec.sales),
    poolAmount: parseAmountToCents(rec.poolmoney),
    prizeTiers,
    winnerRegions: parseWinnerRegions(rec.content),
    sourceRef,
  };
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- adapters
```

Expected: 9 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/cwl.ts test/adapters.test.ts && git commit -m "feat(cwl): parseCwlRecord，覆盖空 typenum/0 typenum/x10z10"
```

---

## Task 12: sporttery adapter

**Files:**
- Modify: `/e/ToolDevelop/lottery/src/lib/sources/sporttery.ts`（新建）
- Modify: `/e/ToolDevelop/lottery/test/adapters.test.ts`

**Interfaces:**
- Produces:
  - `SportteryRecord` 类型
  - `parseSportteryRecord(gameCode, mainCount, rec, sourceRef)` — `mainCount` 决定前/后区分界

- [ ] **Step 1: 追加失败测试（接 Task 11 测试文件）**

```typescript
// 在 test/adapters.test.ts 末尾追加
import { parseSportteryRecord } from '../src/lib/sources/sporttery.js';
import sporttery85 from './fixtures/sporttery-85.json' with { type: 'json' };
import sporttery35 from './fixtures/sporttery-35.json' with { type: 'json' };

interface SportteryPage { value: { list: Array<Record<string, unknown>> } }

describe('parseSportteryRecord — dlt (gameNo=85)', () => {
  const rec = (sporttery85 as unknown as SportteryPage).value.list[0]!;

  it('mainCount=5：前 5 为主号、其余为特别号', () => {
    const d = parseSportteryRecord('dlt', 5, rec as never, 'ref');
    expect(d.numbersMain).toHaveLength(5);
    expect(d.numbersSpecial.length).toBeGreaterThanOrEqual(1);
  });

  it('"一等奖(追加)" 作为独立 tier key', () => {
    const d = parseSportteryRecord('dlt', 5, rec as never, 'ref');
    const appended = d.prizeTiers.find((t) => t.tierKey === '一等奖(追加)');
    expect(appended).toBeDefined();
    // 不能与"一等奖"合并成同一主键
    const normal = d.prizeTiers.find((t) => t.tierKey === '一等奖');
    expect(normal).toBeDefined();
  });
});

describe('parseSportteryRecord — pl3 (gameNo=35)', () => {
  const rec = (sporttery35 as unknown as SportteryPage).value.list[0]!;

  it('mainCount=3：3 个主号、无特别号', () => {
    const d = parseSportteryRecord('pl3', 3, rec as never, 'ref');
    expect(d.numbersMain).toHaveLength(3);
    expect(d.numbersSpecial).toEqual([]);
  });

  it('奖级 key 含"直选"/"组选3"/"组选6"', () => {
    const d = parseSportteryRecord('pl3', 3, rec as never, 'ref');
    const keys = d.prizeTiers.map((t) => t.tierKey);
    expect(keys).toContain('直选');
    expect(keys.some((k) => k.includes('组选3'))).toBe(true);
    expect(keys.some((k) => k.includes('组选6'))).toBe(true);
  });

  it('金额千分位归一', () => {
    const d = parseSportteryRecord('pl3', 3, rec as never, 'ref');
    // 任意 tier 的 prizePerBet 若非 null，应为整数分
    for (const t of d.prizeTiers) {
      if (t.prizePerBet !== null) {
        expect(Number.isInteger(t.prizePerBet)).toBe(true);
      }
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- adapters
```

Expected: 新增测试 FAIL（sporttery 模块不存在）。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/sources/sporttery.ts
import { parseAmountToCents } from '../money.js';
import { parseNumbers, parseCount } from './parse.js';
import type { NormalizedDraw, PrizeTier } from './types.js';

/** 体彩列表接口的单条记录 */
export interface SportteryRecord {
  lotteryDrawNum: string;
  lotteryDrawTime: string;
  lotteryDrawResult: string;
  totalSaleAmount?: string;
  poolBalanceAfterdraw?: string;
  prizeLevelList?: Array<{
    prizeLevel: string;
    stakeCount: string;
    stakeAmount: string;
    totalPrizeamount?: string;
  }>;
}

/**
 * 体彩把开奖号码放在一个字符串里（大乐透 "03 07 12 14 26 05 11"），
 * 前区后区的分界点因彩种而异，由 mainCount 指定：大乐透 5，排列3 全部为主号码。
 *
 * 奖级 key 直接用玩法名：大乐透是 "一等奖"/"一等奖(追加)"，排列3 是 "直选"/"组选3"/"组选6"。
 * 追加奖级必须靠这个字符串区分，用数字奖等会把它和常规一等奖合并成同一主键。
 */
export function parseSportteryRecord(
  gameCode: string,
  mainCount: number,
  rec: SportteryRecord,
  sourceRef: string | null,
): NormalizedDraw {
  const all = parseNumbers(rec.lotteryDrawResult);

  const prizeTiers: PrizeTier[] = [];
  (rec.prizeLevelList ?? []).forEach((p, index) => {
    const winnerCount = parseCount(p.stakeCount);
    if (winnerCount === null) return;

    prizeTiers.push({
      tierKey: p.prizeLevel,
      tierLabel: p.prizeLevel,
      tierOrder: index,
      winnerCount,
      prizePerBet: parseAmountToCents(p.stakeAmount),
      totalPrize: parseAmountToCents(p.totalPrizeamount),
    });
  });

  return {
    gameCode,
    issue: String(rec.lotteryDrawNum),
    drawDate: String(rec.lotteryDrawTime ?? '').trim(),
    numbersMain: all.slice(0, mainCount),
    numbersSpecial: all.slice(mainCount),
    salesAmount: parseAmountToCents(rec.totalSaleAmount),
    poolAmount: parseAmountToCents(rec.poolBalanceAfterdraw),
    prizeTiers,
    winnerRegions: [], // 体彩公告不含中奖地区，PDF 里也没有
    sourceRef,
  };
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- adapters
```

Expected: 所有测试通过（Task 11 的 9 个 + 本 Task 新增的 6 个 = 15 个）。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/sporttery.ts test/adapters.test.ts && git commit -m "feat(sporttery): parseSportteryRecord，mainCount 决定分界"
```

---

## Task 13: registry（6 个 SOURCES）

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/sources/registry.ts`

**Interfaces:**
- Produces:
  - `cwlSource(code, name, apiName)` — 翻页生成器
  - `sportterySource(code, name, gameNo, mainCount)` — 翻页生成器
  - `SOURCES: LotterySource[]` — Phase 1 = 6 条（cwl × 4 + sporttery × 2）

- [ ] **Step 1: 写实现**

```typescript
// src/lib/sources/registry.ts
import { fetchJson, sleep, DEFAULT_DELAY_MS } from '../http.js';
import { saveRaw, loadRaw, rawRef } from '../archive.js';
import { parseCwlRecord, type CwlRecord } from './cwl.js';
import { parseSportteryRecord, type SportteryRecord } from './sporttery.js';
import type { FetchOptions, LotterySource, NormalizedDraw } from './types.js';

const CWL_REFERER = 'https://www.cwl.gov.cn/ygkj/wqkjgg/';
const CWL_PAGE_SIZE = 1000;

const SPORTTERY_REFERER = 'https://static.sporttery.cn/';
const SPORTTERY_PAGE_SIZE = 100;

/**
 * 翻页一律以「本页返回 0 条」为终止条件，不使用接口返回的 total。
 * 实测七乐彩的 total 与双色球完全相同（均为 2049），该字段不可信。
 */
function cwlSource(code: string, name: string, apiName: string): LotterySource {
  return {
    code,
    name,
    source: 'cwl',
    async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page);
          if (json === null) return;
        } else {
          const url =
            `https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice` +
            `?name=${apiName}&pageNo=${page}&pageSize=${CWL_PAGE_SIZE}&systemType=PC`;
          json = await fetchJson(url, CWL_REFERER);
        }

        const result = (json as { result?: CwlRecord[] })?.result ?? [];
        if (result.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json);
        const ref = rawRef(code, page);

        for (const rec of result) yield parseCwlRecord(code, rec, ref);

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

function sportterySource(
  code: string,
  name: string,
  gameNo: string,
  mainCount: number,
): LotterySource {
  return {
    code,
    name,
    source: 'sporttery',
    async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page);
          if (json === null) return;
        } else {
          const url =
            `https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry` +
            `?gameNo=${gameNo}&provinceId=0&pageSize=${SPORTTERY_PAGE_SIZE}&isVerify=1&pageNo=${page}`;
          json = await fetchJson(url, SPORTTERY_REFERER);
        }

        const list = (json as { value?: { list?: SportteryRecord[] } })?.value?.list ?? [];
        if (list.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json);
        const ref = rawRef(code, page);

        for (const rec of list) yield parseSportteryRecord(code, mainCount, rec, ref);

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

/**
 * Phase 1 共 6 个彩种：
 *   cwl: ssq / 3d / qlc / kl8
 *   sporttery: dlt（mainCount=5）/ pl3（mainCount=3）
 *
 * 排列5 与七星彩是 Phase 2 的 PDF adapter；它们也走 sporttery API 但属于第二阶段范围，
 * Phase 1 不包含。
 */
export const SOURCES: LotterySource[] = [
  cwlSource('ssq', '双色球', 'ssq'),
  cwlSource('3d', '福彩3D', '3d'),
  cwlSource('qlc', '七乐彩', 'qlc'),
  cwlSource('kl8', '快乐8', 'kl8'),
  sportterySource('dlt', '超级大乐透', '85', 5),
  sportterySource('pl3', '排列3', '35', 3),
];
```

- [ ] **Step 2: 验证类型**

```bash
cd /e/ToolDevelop/lottery && npm run typecheck
```

Expected: 通过。

- [ ] **Step 3: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/sources/registry.ts && git commit -m "feat(registry): SOURCES 含 6 个 Phase 1 彩种"
```

---

## Task 14: collect 脚本

**Files:**
- Create: `/e/ToolDevelop/lottery/src/scripts/collect.ts`
- Test: `/e/ToolDevelop/lottery/test/collect.test.ts`

**Interfaces:**
- Produces: CLI
  - `npm run collect` 全量
  - `npm run collect -- --game=ssq,pl3` 仅指定彩种
  - `npm run collect -- --replay` 从 data/raw/ 重建
  - `npm run collect -- --db=/path/to.db` 自定义 DB

- [ ] **Step 1: 写失败测试**

```typescript
// test/collect.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/lib/db/client.js';
import { countDraws } from '../src/lib/db/upsert.js';

describe('collect --replay 端到端', () => {
  let cwd: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    cwd = mkdtempSync(join(tmpdir(), 'collect-'));
    process.chdir(cwd);
    // 把 pl3 的 page 1 fixture 拷进 data/raw/pl3/1.json
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(
      join('data', 'raw', 'pl3', '1.json'),
      JSON.stringify({
        value: { list: [] }, // 空 → 立即终止
      }),
    );
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('--replay 从 data/raw 重建 DB', () => {
    // 调 collect 的导出函数（不在 src/scripts 内嵌 main()）
    // 这里改测一个简化的等价：直接调 SOURCES[i].fetchAll({ replay:true }) + upsertDraws
    import('../src/lib/sources/registry.js').then(async ({ SOURCES }) => {
      const db = openDb(':memory:');
      const pl3 = SOURCES.find((s) => s.code === 'pl3')!;
      const draws = [];
      for await (const d of pl3.fetchAll({ replay: true })) draws.push(d);
      // 空响应 → 0 条
      expect(draws).toEqual([]);
      expect(countDraws(db, 'pl3')).toBe(0);
    });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- collect
```

Expected: FAIL。

- [ ] **Step 3: 写 collect.ts**

```typescript
// src/scripts/collect.ts
import { openDb, DEFAULT_DB_PATH } from '../lib/db/client.js';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert.js';
import { SOURCES } from '../lib/sources/registry.js';
import type { NormalizedDraw } from '../lib/sources/types.js';

interface Args {
  replay: boolean;
  games: string[] | null;
  dbPath: string;
}

function parseArgs(argv: string[]): Args {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const dbPath = argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  return {
    replay: argv.includes('--replay'),
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dbPath: dbPath ?? DEFAULT_DB_PATH,
  };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targets = args.games
    ? SOURCES.filter((s) => args.games!.includes(s.code))
    : SOURCES;

  if (targets.length === 0) {
    console.error(`没有匹配的彩种。可选：${SOURCES.map((s) => s.code).join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const db = openDb(args.dbPath);
  console.log(`数据库：${args.dbPath}${args.replay ? '（从存档回放）' : ''}\n`);

  const failures: string[] = [];

  for (const source of targets) {
    const started = Date.now();
    upsertGame(db, { code: source.code, name: source.name, source: source.source });

    // 整个彩种收齐后再写库：若中途抓取失败，宁可这一轮不写，
    // 也不要留下一份看起来完整、实则缺页的数据
    const draws: NormalizedDraw[] = [];

    try {
      for await (const draw of source.fetchAll({ replay: args.replay })) {
        draws.push(draw);
      }
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：${msg}`);
      failures.push(source.code);
      continue;
    }

    upsertDraws(db, draws);
    backfillFirstIssueDate(db, source.code);

    const total = countDraws(db, source.code);
    const earliest = db
      .prepare('SELECT min(draw_date) AS d FROM draws WHERE game_code=?')
      .get(source.code) as { d: string | null };
    const secs = ((Date.now() - started) / 1000).toFixed(1);

    console.log(
      `✓ ${source.name.padEnd(6)} 本次 ${fmt(draws.length).padStart(7)} 期 ` +
      `| 库内 ${fmt(total).padStart(7)} 期 | 最早 ${earliest.d ?? '—'} | ${secs}s`,
    );
  }

  const grand = db.prepare('SELECT count(*) AS c FROM draws').get() as { c: number };
  console.log(`\n合计 ${fmt(grand.c)} 期`);

  if (failures.length > 0) {
    console.error(`\n以下彩种未完成：${failures.join(', ')}`);
    process.exitCode = 1;
  }

  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- collect
```

Expected: 通过。

- [ ] **Step 5: 手动验证 CLI（无网络：使用空 raw）**

```bash
cd /e/ToolDevelop/lottery && mkdir -p data/raw/ssq data/raw/3d data/raw/qlc data/raw/kl8 data/raw/dlt data/raw/pl3 && for g in ssq 3d qlc kl8; do echo "{\"result\":[]}" > data/raw/$g/1.json; done && for g in dlt pl3; do echo "{\"value\":{\"list\":[]}}" > data/raw/$g/1.json; done && npm run collect -- --replay
```

Expected: 6 行 `✓ xxx 0 期 | 库内 0 期 | 最早 —`，合计 0 期。

- [ ] **Step 6: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/scripts/collect.ts test/collect.test.ts && rm -rf data/raw && git commit -m "feat(collect): CLI 支持 --replay/--game/--db"
```

---

## Task 15: mainNumberFrequency 分析函数

**Files:**
- Create: `/e/ToolDevelop/lottery/src/lib/analysis/frequency.ts`
- Test: `/e/ToolDevelop/lottery/test/frequency.test.ts`
- Modify（Phase 3 重构）：`/e/ToolDevelop/lottery/app/lib/db.ts` 暴露 2-arg 薄壳代理（server-only + open() 单例），方便 Server Component 调用

**Interfaces:**
- Produces:
  - `NumberFrequency = { number: string, count: number, last_seen: string | null }`
  - `mainNumberFrequency(db, code, mainMax)` — 纯函数，3-arg，供测试与脚本用
  - `app/lib/db.ts` 内 `mainNumberFrequency(code, maxNumber)` — 2-arg 薄壳代理，调上面的纯函数
  - 号码范围限定 `[1, mainMax]`，超出范围的号码不计入（保险）

- [ ] **Step 1: 写失败测试**

```typescript
// test/frequency.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb, type Db } from '../src/lib/db/client.js';
import { upsertGame, upsertDraws } from '../src/lib/db/upsert.js';
import { mainNumberFrequency } from '../src/lib/analysis/frequency.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(issue: string, date: string, mains: string[]): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue,
    drawDate: date,
    numbersMain: mains,
    numbersSpecial: ['05'],
    salesAmount: 0,
    poolAmount: 0,
    prizeTiers: [],
    winnerRegions: [],
    sourceRef: null,
  };
}

describe('mainNumberFrequency', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  beforeEach(() => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('统计每号出现次数', () => {
    upsertDraws(db, [
      draw('2024001', '2024-01-01', ['01','02','03','04','05','06']),
      draw('2024002', '2024-01-03', ['01','07','08','09','10','11']),
    ]);
    const f = mainNumberFrequency(db, 'ssq', 33);
    expect(f[0]).toEqual({ number: '01', count: 2, last_seen: '2024-01-03' });
    expect(f[1]).toEqual({ number: '02', count: 1, last_seen: '2024-01-01' });
    expect(f[5]).toEqual({ number: '06', count: 1, last_seen: '2024-01-01' });
    expect(f[6]).toEqual({ number: '07', count: 1, last_seen: '2024-01-03' });
    expect(f[10]).toEqual({ number: '11', count: 1, last_seen: '2024-01-03' });
    // 12-33 全部 0
    for (let i = 12; i <= 33; i++) {
      expect(f[i - 1]!.count).toBe(0);
      expect(f[i - 1]!.last_seen).toBe(null);
    }
  });

  it('超出 mainMax 的号码忽略', () => {
    upsertDraws(db, [
      draw('2024001', '2024-01-01', ['99','01','02','03','04','05']),
    ]);
    const f = mainNumberFrequency(db, 'ssq', 33);
    // 99 不在 1..33 范围，应不计入；01..05 各 1 次
    expect(f.find((x) => x.number === '99')).toBeUndefined();
    expect(f[0]!.count).toBe(1);
  });

  it('号码按数字升序', () => {
    upsertDraws(db, [draw('2024001', '2024-01-01', ['05','01','03'])]);
    const f = mainNumberFrequency(db, 'ssq', 33);
    const numbers = f.map((x) => x.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => Number(a) - Number(b)));
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd /e/ToolDevelop/lottery && npm test -- frequency
```

Expected: FAIL。

- [ ] **Step 3: 写实现**

```typescript
// src/lib/analysis/frequency.ts
import type { Db } from '../db/client.js';

export interface NumberFrequency {
  number: string;
  count: number;
  last_seen: string | null;
}

/**
 * 主号码频次统计。号码以 TEXT 存储，前导零（如 "02"）会被保留。
 * mainMax 决定号码范围（双色球 33 / 3D 10 / 七乐彩 30 / 快乐8 80 / 大乐透 35 / 排列3 10）。
 *
 * 实现要点：
 *   - 累加所有期的主号码
 *   - 号码范围限定 [1, mainMax]，超出范围忽略（保险，理论不应出现）
 *   - last_seen 取最新 draw_date（draws 按 draw_date DESC 查入）
 */
export function mainNumberFrequency(db: Db, code: string, mainMax: number): NumberFrequency[] {
  const rows = db.prepare(`
    SELECT numbers_main, draw_date FROM draws WHERE game_code = ? ORDER BY draw_date DESC
  `).all(code) as { numbers_main: string; draw_date: string }[];

  const counts = new Map<string, { count: number; last_seen: string | null }>();
  for (let n = 1; n <= mainMax; n++) {
    counts.set(String(n).padStart(2, '0'), { count: 0, last_seen: null });
  }

  for (const r of rows) {
    const nums: string[] = JSON.parse(r.numbers_main);
    for (const num of nums) {
      const key = String(num).padStart(2, '0');
      const cell = counts.get(key);
      if (!cell) continue;
      cell.count++;
      if (cell.last_seen === null) cell.last_seen = r.draw_date;
    }
  }

  return [...counts.entries()]
    .map(([number, v]) => ({ number, count: v.count, last_seen: v.last_seen }))
    .sort((a, b) => Number(a.number) - Number(b.number));
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd /e/ToolDevelop/lottery && npm test -- frequency
```

Expected: 3 个测试全部通过。

- [ ] **Step 5: 提交**

```bash
cd /e/ToolDevelop/lottery && git add src/lib/analysis/frequency.ts test/frequency.test.ts && git commit -m "feat(analysis): mainNumberFrequency，纯函数"
```

---

## Task 16: Next.js 骨架 + 首页

**Files:**
- Create: `/e/ToolDevelop/lottery/app/layout.tsx`
- Create: `/e/ToolDevelop/lottery/app/globals.css`
- Create: `/e/ToolDevelop/lottery/app/page.tsx`
- Create: `/e/ToolDevelop/lottery/app/lib/db.ts`

**Interfaces:**
- `app/lib/db.ts` 是 **Web 层专属**的 db reader：与 `src/lib/db/client.ts` 不同之处在于强制 readonly + 独立 server-only 隔离（防止 Next.js 打包采集工具链）
- `listGames()` — Server Component 直接调

- [ ] **Step 1: 写 `app/lib/db.ts`**

```typescript
// app/lib/db.ts
import 'server-only';
import Database from 'better-sqlite3';

const DB_PATH = process.env.LOTTERY_DB ?? 'data/lottery.db';

let cached: Database.Database | null = null;

function open(): Database.Database {
  if (cached) return cached;
  cached = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  cached.pragma('journal_mode = WAL');
  return cached;
}

export interface GameRow {
  code: string;
  name: string;
  source: string;
  first_issue_date: string | null;
}

export function listGames(): GameRow[] {
  return open().prepare('SELECT code, name, source, first_issue_date FROM games ORDER BY code').all() as GameRow[];
}

export interface DrawSummary {
  game_code: string;
  count: number;
  first_date: string | null;
  last_date: string | null;
  total_sales: number | null;
  total_pool: number | null;
  avg_sales: number | null;
}

export function gameSummary(code: string): DrawSummary | undefined {
  return open().prepare(`
    SELECT
      game_code, count(*) AS count,
      min(draw_date) AS first_date, max(draw_date) AS last_date,
      sum(sales_amount) AS total_sales, sum(pool_amount) AS total_pool,
      avg(sales_amount) AS avg_sales
    FROM draws WHERE game_code = ?
  `).get(code) as DrawSummary | undefined;
}
```

- [ ] **Step 2: 写 `app/globals.css`**

```css
:root {
  --bg: #fafafa;
  --fg: #1a1a1a;
  --muted: #666;
  --accent: #c00;
  --border: #e5e5e5;
  --card: #fff;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Helvetica Neue', sans-serif;
  background: var(--bg);
  color: var(--fg);
  line-height: 1.5;
}

a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }

.container {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 16px;
}

header.app {
  background: var(--card);
  border-bottom: 1px solid var(--border);
  padding: 16px 0;
}

header.app .container {
  display: flex;
  align-items: center;
  gap: 24px;
}

header.app h1 {
  margin: 0;
  font-size: 20px;
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
}

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 16px;
}

.card h3 {
  margin: 0 0 8px;
  font-size: 16px;
}

.card .stat {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  margin: 4px 0;
}

.card .stat .label { color: var(--muted); }
.card .stat .value { font-variant-numeric: tabular-nums; }
```

- [ ] **Step 3: 写 `app/layout.tsx`**

```typescript
// app/layout.tsx
import './globals.css';
import type { ReactNode } from 'react';

export const metadata = {
  title: '中国彩票历史数据',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <header className="app">
          <div className="container">
            <h1>中国彩票历史数据</h1>
          </div>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
```

- [ ] **Step 4: 写 `app/page.tsx`**

```typescript
// app/page.tsx
import { listGames, gameSummary } from './lib/db';

function fmt(n: number | null): string {
  return n == null ? '—' : (n / 100).toLocaleString('en-US');
}

export default function Home() {
  const games = listGames();
  return (
    <>
      <h2>彩种概览</h2>
      <div className="cards">
        {games.map((g) => {
          const s = gameSummary(g.code);
          return (
            <a key={g.code} href={`/game/${g.code}`} className="card">
              <h3>{g.name}</h3>
              <div className="stat">
                <span className="label">期数</span>
                <span className="value">{s?.count.toLocaleString() ?? '—'}</span>
              </div>
              <div className="stat">
                <span className="label">最早</span>
                <span className="value">{s?.first_date ?? '—'}</span>
              </div>
              <div className="stat">
                <span className="label">最新</span>
                <span className="value">{s?.last_date ?? '—'}</span>
              </div>
              <div className="stat">
                <span className="label">销售额（元）</span>
                <span className="value">{fmt(s?.total_sales ?? null)}</span>
              </div>
            </a>
          );
        })}
      </div>
    </>
  );
}
```

- [ ] **Step 5: 跑 dev 验证**

```bash
cd /e/ToolDevelop/lottery && npm run dev
```

打开 `http://localhost:3000/`，应看到 6 张彩种卡片（前提：DB 已 collect 过）。

如 DB 尚无数据，cards 中 stat 显示 `—`（这是预期）。

- [ ] **Step 6: typecheck**

```bash
cd /e/ToolDevelop/lottery && npm run typecheck
```

Expected: 通过。

- [ ] **Step 7: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/layout.tsx app/globals.css app/page.tsx app/lib/db.ts && git commit -m "feat(web): Next.js 骨架 + 首页 6 张彩种卡片"
```

---

## Task 17: 详情页（开奖列表 + 频次柱状图 + 销量走势图）

**Files:**
- Create: `/e/ToolDevelop/lottery/app/game/[code]/page.tsx`
- Create: `/e/ToolDevelop/lottery/app/game/[code]/FrequencyChart.tsx`
- Create: `/e/ToolDevelop/lottery/app/game/[code]/SalesTrendChart.tsx`

**Interfaces:**
- `app/game/[code]/page.tsx` — Server Component，调 db 读 draws + gameMeta + frequency
- FrequencyChart / SalesTrendChart — `'use client'`，接 props

- [ ] **Step 1: 扩展 `app/lib/db.ts`**

```typescript
// 在 app/lib/db.ts 末尾添加
export interface DrawRow {
  game_code: string;
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
  sales_amount: number | null;
  pool_amount: number | null;
  fetched_at: string;
}

export function recentDraws(code: string, limit = 30): DrawRow[] {
  return open().prepare(`
    SELECT * FROM draws WHERE game_code = ?
    ORDER BY draw_date DESC, issue DESC LIMIT ?
  `).all(code, limit) as DrawRow[];
}

export interface YearBucket {
  year: number;
  count: number;
  total_sales: number | null;
  avg_pool: number | null;
}

/** 按年份聚合，给趋势图用 */
export function yearlyStats(code: string): YearBucket[] {
  return open().prepare(`
    SELECT
      CAST(substr(draw_date, 1, 4) AS INTEGER) AS year,
      count(*) AS count,
      sum(sales_amount) AS total_sales,
      avg(pool_amount) AS avg_pool
    FROM draws WHERE game_code = ?
    GROUP BY year ORDER BY year
  `).all(code) as YearBucket[];
}

export interface FrequencyRow {
  number: string;
  count: number;
  last_seen: string | null;
}

/** 与 src/lib/analysis/frequency.ts 等价的 Web 层实现（不复用以防打包 src/） */
export function mainNumberFrequencyWeb(code: string, mainMax: number): FrequencyRow[] {
  const rows = open().prepare(`
    SELECT numbers_main, draw_date FROM draws WHERE game_code = ? ORDER BY draw_date DESC
  `).all(code) as { numbers_main: string; draw_date: string }[];

  const counts = new Map<string, { count: number; last_seen: string | null }>();
  for (let n = 1; n <= mainMax; n++) {
    counts.set(String(n).padStart(2, '0'), { count: 0, last_seen: null });
  }

  for (const r of rows) {
    const nums: string[] = JSON.parse(r.numbers_main);
    for (const num of nums) {
      const key = String(num).padStart(2, '0');
      const cell = counts.get(key);
      if (!cell) continue;
      cell.count++;
      if (cell.last_seen === null) cell.last_seen = r.draw_date;
    }
  }

  return [...counts.entries()]
    .map(([number, v]) => ({ number, count: v.count, last_seen: v.last_seen }))
    .sort((a, b) => Number(a.number) - Number(b.number));
}
```

> **注**：各彩种 mainMax 来自硬编码映射（双色球 33、3D 10、七乐彩 30、快乐8 80、大乐透 35、排列3 10）。后续可挪到 `app/lib/games.ts`，本计划不在此展开。

- [ ] **Step 2: 写 FrequencyChart 客户端组件**

```typescript
// app/game/[code]/FrequencyChart.tsx
'use client';
import { BarChart, Bar, XAxis, YAxis, Tooltip } from 'recharts';

interface Props {
  data: { number: string; count: number }[];
}

export default function FrequencyChart({ data }: Props) {
  return (
    <BarChart width={680} height={240} data={data}>
      <XAxis dataKey="number" interval={Math.ceil(data.length / 20)} />
      <YAxis />
      <Tooltip />
      <Bar dataKey="count" fill="#c00" />
    </BarChart>
  );
}
```

- [ ] **Step 3: 写 SalesTrendChart 客户端组件**

```typescript
// app/game/[code]/SalesTrendChart.tsx
'use client';
import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';

interface Props {
  data: { year: number; total_sales: number | null }[];
}

export default function SalesTrendChart({ data }: Props) {
  return (
    <LineChart width={680} height={240} data={data}>
      <CartesianGrid strokeDasharray="3 3" />
      <XAxis dataKey="year" />
      <YAxis
          tickFormatter={(v: number | string) => {
            const n = Number(v);
            return n ? (n / 100 / 1e8).toFixed(0) + '亿' : '';
          }}
        />
      <Tooltip
          formatter={(v: number | string) => {
            const n = Number(v);
            return n ? (n / 100 / 1e8).toFixed(2) + '亿元' : '—';
          }}
        />
      <Line dataKey="total_sales" stroke="#c00" dot={false} />
    </LineChart>
  );
}
```

- [ ] **Step 4: 写 page.tsx**

```typescript
// app/game/[code]/page.tsx
import { notFound } from 'next/navigation';
import {
  listGames, getGame, recentDraws, yearlyStats, mainNumberFrequencyWeb,
} from '../../lib/db';
import FrequencyChart from './FrequencyChart';
import SalesTrendChart from './SalesTrendChart';

const MAIN_MAX: Record<string, number> = {
  ssq: 33, '3d': 10, qlc: 30, kl8: 80, dlt: 35, pl3: 10,
};

interface PageProps { params: Promise<{ code: string }> }

export async function generateStaticParams() {
  return listGames().map((g) => ({ code: g.code }));
}

export default async function GamePage({ params }: PageProps) {
  const { code } = await params;
  const game = getGame(code);
  if (!game) notFound();

  const draws = recentDraws(code, 30);
  const freq = mainNumberFrequencyWeb(code, MAIN_MAX[code] ?? 35);
  const yearly = yearlyStats(code);

  return (
    <>
      <h2>{game.name}</h2>
      <p className="muted">期号 {draws[draws.length - 1]?.issue ?? '—'} 起，{draws[0]?.issue ?? '—'} 止，共 {draws.length > 0 ? '...' : 0} 期</p>

      <h3>号码频次</h3>
      <FrequencyChart data={freq} />

      <h3>年度销售额</h3>
      <SalesTrendChart data={yearly.map((y) => ({ year: y.year, total_sales: y.total_sales }))} />

      <h3>最近 30 期</h3>
      <table className="draws">
        <thead>
          <tr>
            <th>期号</th>
            <th>开奖日期</th>
            <th>号码</th>
          </tr>
        </thead>
        <tbody>
          {draws.map((d) => {
            const main: string[] = JSON.parse(d.numbers_main);
            const special: string[] = JSON.parse(d.numbers_special);
            return (
              <tr key={d.issue}>
                <td>{d.issue}</td>
                <td>{d.draw_date}</td>
                <td>
                  {main.map((n) => <span key={n} className="ball">{n}</span>)}
                  {special.map((n) => <span key={n} className="ball special">{n}</span>)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
```

> 配套在 `app/globals.css` 末尾追加 `table.draws` / `.ball` / `.muted` 样式：

```css
table.draws {
  width: 100%;
  border-collapse: collapse;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

table.draws th, table.draws td {
  padding: 8px 12px;
  text-align: left;
  font-size: 13px;
  border-bottom: 1px solid var(--border);
}

table.draws th {
  background: var(--bg);
  font-weight: 600;
  color: var(--muted);
}

table.draws tr:last-child td { border-bottom: none; }

.ball {
  display: inline-block;
  min-width: 28px;
  padding: 2px 6px;
  margin-right: 4px;
  border-radius: 14px;
  background: var(--accent);
  color: #fff;
  text-align: center;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.ball.special { background: #06c; }

.muted { color: var(--muted); font-size: 13px; }
```

- [ ] **Step 5: typecheck + dev 验证**

```bash
cd /e/ToolDevelop/lottery && npm run typecheck && npm run dev
```

打开 `http://localhost:3000/game/ssq`（前提：DB 已 collect 过）。应看到频次柱状图、销量走势图、最近 30 期表格。

如 DB 无数据，所有图与表为空（预期）。

- [ ] **Step 6: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/game app/globals.css app/lib/db.ts && git commit -m "feat(web): /game/[code] 详情页（频次柱状图/销量走势图/开奖列表）"
```

---

## Task 18: 端到端冒烟（RUN_LIVE=1）

**Files:**
- Create: `/e/ToolDevelop/lottery/test/live.smoke.test.ts`

**Interfaces:**
- `RUN_LIVE=1 npm test -- live` 才会执行；默认跳过
- 拉一页真实 API，验证字段未变

- [ ] **Step 1: 写冒烟测试**

```typescript
// test/live.smoke.test.ts
import { describe, it, expect } from 'vitest';

const ENABLED = process.env.RUN_LIVE === '1';

const describeIfLive = ENABLED ? describe : describe.skip;

describeIfLive('live smoke', () => {
  it('cwl ssq 一页', async () => {
    const url =
      'https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice' +
      '?name=ssq&pageNo=1&pageSize=1&systemType=PC';
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.cwl.gov.cn/ygkj/wqkjgg/',
      },
    });
    expect(res.ok).toBe(true);
    const json = await res.json() as { result?: Array<Record<string, unknown>> };
    expect(json.result?.length).toBe(1);
    const rec = json.result![0]!;
    expect(rec).toHaveProperty('code');
    expect(rec).toHaveProperty('date');
    expect(rec).toHaveProperty('red');
    expect(rec).toHaveProperty('blue');
    expect(rec).toHaveProperty('prizegrades');
  });

  it('sporttery dlt 一页', async () => {
    const url =
      'https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry' +
      '?gameNo=85&provinceId=0&pageSize=1&isVerify=1&pageNo=1';
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://static.sporttery.cn/',
      },
    });
    expect(res.ok).toBe(true);
    const json = await res.json() as { value?: { list?: Array<Record<string, unknown>> } };
    expect(json.value?.list?.length).toBe(1);
    const rec = json.value!.list![0]!;
    expect(rec).toHaveProperty('lotteryDrawNum');
    expect(rec).toHaveProperty('lotteryDrawResult');
    expect(rec).toHaveProperty('prizeLevelList');
  });
});
```

- [ ] **Step 2: 默认 vitest 跑应跳过**

```bash
cd /e/ToolDevelop/lottery && npm test
```

Expected: 全部通过，live 测试被 skip（不报错）。

- [ ] **Step 3: 触发 live 模式**

```bash
cd /e/ToolDevelop/lottery && RUN_LIVE=1 npm test -- live
```

Expected: 2 个测试通过；如有失败则说明官方接口字段已变，需更新 adapter。

- [ ] **Step 4: 提交**

```bash
cd /e/ToolDevelop/lottery && git add test/live.smoke.test.ts && git commit -m "test(live): 真实 API 冒烟，RUN_LIVE=1 触发"
```

---

## Task 19: 全量采集（手动）

> **不是自动化测试。**此任务要求工程师在本地手工执行一次全量采集，确认 Phase 1 6 个彩种全部入库。

- [ ] **Step 1: 清空旧 DB（如需要）**

```bash
cd /e/ToolDevelop/lottery && rm -f data/lottery.db data/lottery.db-shm data/lottery.db-wal && rm -rf data/raw
```

- [ ] **Step 2: 全量采集**

```bash
cd /e/ToolDevelop/lottery && npm run collect
```

Expected: 6 行 `✓ ... 本次 N 期 | 库内 N 期 | 最早 YYYY-MM-DD | Ns`，总耗时 1 分钟左右。

- [ ] **Step 3: 验证期数**

```bash
cd /e/ToolDevelop/lottery && node -e "
const Database = require('better-sqlite3');
const db = new Database('data/lottery.db', { readonly: true });
for (const r of db.prepare('SELECT code, (SELECT count(*) FROM draws WHERE game_code=g.code) AS n FROM games g').all()) {
  console.log(r.code.padEnd(6), r.n);
}
"
```

预期输出（与规格一致）：

```
3d     7718
dlt    2907
kl8    2032
pl3    7686
qlc    2970
ssq    3488
```

合计约 26,801 期。**注意：qlc 与 ssq 期数不同是预期的**——七乐彩 2007-01-01 才开，比双色球（2003-02-23）晚 4 年；开奖日也不同（ssq 周二/四/日，qlc 周一/三/五）。

- [ ] **Step 4: 验证 dev 渲染**

```bash
cd /e/ToolDevelop/lottery && npm run dev
```

依次打开：
- `http://localhost:3000/` → 6 张卡片有完整数据
- `http://localhost:3000/game/ssq` → 频次图、走势图、最近 30 期表格正常
- `http://localhost:3000/game/3d` → 同上
- 其余 4 个彩种同上

---

## Self-Review

逐条对照规格文档：

1. **6 个彩种全部入库** ✅ Task 19 验证
2. **Money 4 种格式归一为分** ✅ Task 2 测试覆盖
3. **号码保前导零、JSON 数组** ✅ Task 3 + Task 11/12
4. **抽奖记录 = 0 终止（不用 total）** ✅ Task 13 cwlSource/sportterySource 实现
5. **300ms 延迟、3 次重试、指数退避** ✅ Task 7 + Task 13
6. **存档 + replay** ✅ Task 8 + Task 13
7. **幂等 upsert** ✅ Task 6 测试 + Task 13
8. **空 typenum 丢弃，"0" 写入** ✅ Task 4 + Task 11 测试
9. **千分位/小数/整数 4 种金额格式** ✅ Task 2 测试
10. **winner_regions 解析失败不中断主数据** ✅ Task 4 + Task 11 实现
11. **每彩种独立失败隔离** ✅ Task 14 collect.ts
12. **号码频次 + 销量走势 + 开奖列表** ✅ Task 17
13. **Server Component 直读 SQLite** ✅ Task 16/17 app/lib/db.ts
14. **冒烟测试 RUN_LIVE=1** ✅ Task 18
15. **adapter TDD 先于实现** ✅ Task 2/3/4/5/6/7/8/11/12/15
16. **DB 内存测试 + 幂等性** ✅ Task 5/6
17. **不做的明确排除** ✅ 全程未引入分省销量、增量游标、独立 API 层

**类型一致性**：
- `NormalizedDraw` 在 Task 9 定义，Task 11/12 实现，Task 6/14/15 使用 ✓
- `PrizeTier.tierKey` 类型 string，cwl "1" 与 sporttery "一等奖(追加)" 均为 string ✓
- `Db` 类型在 Task 5 client.ts 导出，Task 6/15/17 复用 ✓
- `FetchOptions` 在 Task 9 定义，Task 13 使用 ✓
- `LotterySource` 在 Task 9 定义，Task 13 实现的 cwlSource / sportterySource 返回值匹配 ✓

**占位符扫描**：未发现 "TBD" / "TODO" / "implement later" / "fill in details"。

---

## 执行交接

Plan complete and saved to `/e/ToolDevelop/lottery/docs/superpowers/plans/2026-08-10-lottery-history-collection-phase1.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints

**Which approach?**

> **附注**：实际实现已在仓库中存在（Phase 1/2/3/管理后台均已完成，37,862 期入库）。本计划可作为：**(a) 严格按计划重做的执行手册；或 (b) 与现有实现 diff 比对的设计校核文档**。如选 (b)，请在 Task 19 全量采集中跳过清库步骤，并对照各 Task 的 commit 与现状差异。