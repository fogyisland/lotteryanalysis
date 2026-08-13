# 算法预测引擎（Ensemble Scoring）— 设计

## 目标

在保留既有 `/game/[code]`、6 维冷热分析、走势图的基础上，新增独立预测页 `/game/[code]/predict`：

- **Ensemble Scoring 引擎**：4 阶段管线（归一化 → 权重分配 → 融合 → 组合搜索），将 3 个子模型输出融合为可解释的 Top N 推荐组合。
- **3 个子模型**：Bayes（贝叶斯推断，静态先验 + 指数衰减条件概率）、Markov（多位置状态转移矩阵）、DL（真 LSTM/Transformer via `@tensorflow/tfjs`）。
- **Bagua 独立 Tab**：洛书九宫 + 五行旺衰，作为玄学派独立展示，**不参与主融合**。
- **双权重轨道**：手动（3 滑动条 + temperature + λ + topN） + 自适应（γ + K，基于近 K 期 Brier Score 回测）。
- **强合规**：顶部恒示横幅 + 首次访问 Modal + 输出水印，明确"独立随机事件" + "for entertainment only"。

## Context

- repo 已全栈切到 MySQL（Tasks 1-13 shipped，commits 7537f48..fcda884）。
- 子项目 4/4（admin 调度 + 报警 + 设置）已 ship（commits 9252a61..a4238d2），`/admin/settings` 页面已存在。
- 既有 6 维冷热分析 (`/game/[code]/numbers`) 已规划但未实现；本 spec 不依赖 6 维分析，可独立 ship。
- 项目背景：Next.js 16.3.0 + React 19 + mysql2 + Turbopack + 相对 import 无 `.js` 后缀（AGENTS.md 强制）。
- 玄学派（Bagua）原计划与 Bayes/Markov/DL 一起进主融合；本 spec 将其拆为**独立 Tab**，避免概率空间语义不一致（洛书九宫映射不是天然的概率输出）。

## 范围（不做）

- ❌ 付费推荐 / 会员 / 付费墙
- ❌ 推送通知 / 短信 / 微信
- ❌ 历史预测胜率报表 / 跨期命中追溯
- ❌ 跨彩种融合
- ❌ 限频 / IP 限流 / 用户账号
- ❌ 客户端 tfjs 推理（仅服务端训练 + 服务端推理）
- ❌ per-game 独立 LSTM 调参（统一架构 + 各自训练）
- ❌ 重新设计 6 维冷热分析 / 走势图
- ❌ 模型版本管理 UI（version 字符串在输出中展示，但不提供 A/B 切换）
- ❌ 推荐导出为图片 / PDF / 邮件

## 架构

```
┌─────────────────────────────────────────────────────────────────┐
│ app/game/[code]/predict/  (UI)                                   │
│  page.tsx          (server) GET 渲染默认 form + Disclaimer       │
│  PredictClient.tsx (client) tab 切换 + 表单 + 输出               │
│  PredictForm.tsx          3 weight sliders + temperature + λ + γ + K + topN
│  PredictOutput.tsx        Top 10 表 + 单号热图 + model hash badge │
│  BaguaPanel.tsx           Bagua 独立 tab（数字彩种 only）       │
│  Disclaimer.tsx           顶部恒示横幅 + 首次访问 Modal          │
│  actions.ts               predictAction（'use server'）         │
│  action-types.ts          PredictResult / PredictError          │
└────────────────┬────────────────────────────────────────────────┘
                 │
                 ▼ predictAction(gameCode, WeightConfig)
┌────────────────────────────────────────────────────────────────┐
│ src/lib/predict/  (engine)                                       │
│  types.ts                 ScoringProvider + WeightConfig + ...   │
│  normalize.ts             Phase 1: L1 norm + softmax(T)          │
│  weight.ts                Phase 2: manual + adaptive (Brier)     │
│  fuse.ts                  Phase 3: 线性加权 + λ uniform 平滑    │
│  combinator.ts            Phase 4: beam search + rule filter     │
│  rule-filter.ts           冷热比/奇偶比/和值/跨度 penalty        │
│  game-meta.ts             各彩种常量（maxNum / pickCount / 区间）│
│  providers/                                                     │
│    BayesProvider.ts       Bayesian inference                       │
│    MarkovProvider.ts      Markov chain multi-position             │
│    DlProvider.ts          @tensorflow/tfjs inference                │
│    BaguaProvider.ts       洛书九宫 + 五行旺衰（独立 tab only）    │
└────────────────────────────────────────────────────────────────┘
                 │
                 ▼ (training)
┌────────────────────────────────────────────────────────────────┐
│ scripts/train-lstm.ts  (offline training, devDep tfjs-node)     │
│   → data/models/<game>-model.json      (committed)              │
│   → data/models/<game>-weights.bin     (.gitignore)             │
└────────────────────────────────────────────────────────────────┘
```

模块依赖（单向）：
```
Providers → normalize → weight → fuse → combinator → output
                                ↑
                          rule-filter (penalty input)
                          game-meta (constants)
```

## 接口

### ScoringProvider

```typescript
// src/lib/predict/types.ts
export interface ScoringInput {
  gameCode: GameCode;
  draws: number[][];      // 最近 K 期，每期是号码数组；老→新
  maxNum: number;         // 主区最大值；ssq=33 / dlt=35 / 3d=10 / kl8=80
}

export interface ScoringProvider {
  readonly name: 'bayes' | 'markov' | 'dl' | 'bagua';
  score(input: ScoringInput): Promise<number[]>;  // 长度 = maxNum
}
```

### WeightConfig + PredictResult

```typescript
export type WeightMode = 'manual' | 'adaptive';

export interface WeightConfig {
  mode: WeightMode;
  manual?: { bayes: number; markov: number; dl: number };  // sum=1, all ≥0
  adaptive?: { gamma: number; K: number };
  temperature: number;     // softmax T, default 1.0
  lambdaSmooth: number;    // uniform 混合, default 0.05
  ruleWeights?: {
    hotColdRatio: number;  // default 1.0
    oddEven: number;       // default 1.0
    sumRange: number;      // default 1.0
    span: number;          // default 1.0
  };
  topN: number;            // default 10, max 50
}

export interface RulePenalty {
  rule: 'hotColdRatio' | 'oddEven' | 'sumRange' | 'span';
  violation: number;       // 0..1+
  weighted: number;        // violation * ruleWeight
}

export interface PredictResult {
  ok: true;
  perNumberScores: Array<{ num: number; score: number }>;
  topCombinations: Array<{
    combo: number[];
    score: number;
    penalties: RulePenalty[];
    finalScore: number;
  }>;
  weightsUsed: { bayes: number; markov: number; dl: number };
  weightMode: WeightMode;
  providerVersions: { bayes: 'v1'; markov: 'v1'; dl: string };  // dl = sha256(model+weights)
  computedAt: string;       // ISO
}

export type PredictError =
  | { ok: false; error: 'db_error' }
  | { ok: false; error: 'invalid_weights' }
  | { ok: false; error: 'invalid_params' }
  | { ok: false; error: 'compute_timeout' }
  | { ok: false; error: 'all_providers_failed' };
```

### game-meta

```typescript
// src/lib/predict/game-meta.ts
export const GAME_META: Record<GameCode, {
  mainMax: number;
  mainPick: number;
  specialMax: number | null;
  specialPick: number | null;
  ruleRanges?: {  // 用于 rule-filter
    hotColdRatio?: [number, number];
    oddEven?: [number, number];
    sumRange?: [number, number];
    span?: [number, number];
  };
  baguaApplicable: boolean;
}>;
```

各彩种配置：

| Game | mainMax | mainPick | specialMax | specialPick | 和值区间 | 跨度 | Bagua |
|---|---|---|---|---|---|---|---|
| ssq | 33 | 6 | 16 | 1 | 80–120 | 18–28 | ❌ |
| dlt | 35 | 5 | 12 | 2 | 60–110 | 15–30 | ❌ |
| 3d | 10 | 3 | — | — | 0–27 | 0–9 | ✅ |
| pl3 | 10 | 3 | — | — | 0–27 | 0–9 | ✅ |
| pl5 | 10 | 5 | — | — | 0–45 | 0–9 | ✅ |
| qxc | 14 | 7 | — | — | 0–91 | 0–13 | ✅ |
| kl8 | 80 | 20 | — | — | — | — | ❌（主区） |
| qlc | 30 | 7 | — | — | 50–130 | 15–28 | ❌ |

## 各 Provider 详细算法

### BayesProvider

```typescript
// src/lib/predict/providers/BayesProvider.ts
//
// 算法:
//   Prior  P(i) = (count(i) + α) / (total + α·N),  α = 1 (Laplace smoothing)
//   Cond   P(Xₜ | i) = ∏ₜ [count(i appears in draw t) · wₜ + ε] / total(t)
//          wₜ = e^(-t/τ), τ = 50       // 指数衰减，越近权重越大
//   Post   P(i | X) ∝ P(X | i) · P(i)   // 末尾 L1 归一化
//
// 输出: number[] (length N), sums to 1
//
// 成本: O(N × K). K = draws.length (~1000). < 1ms per call.
// 边角: K=0 → uniform; all-zero counts → uniform.
```

### MarkovProvider

```typescript
// src/lib/predict/providers/MarkovProvider.ts
//
// 多位置状态转移:
//   ssq main (6 from 33): 6 个独立位置链 (1..6), 各自 N×N 转移矩阵
//   dlt main (5 from 35): 5 个独立位置链
//   3d/pl3/pl5/qxc: 多个数字位（每个数字独立 1-9 或 1-10/14 空间）
//   kl8: 1-step co-occurrence P(j appears next | i just appeared)
//
// 输出: number[] (length N), sums to 1 (各位置矩阵行平均 + L1 norm)
//
// 成本: O(N² + K·N). 单次构建矩阵 < 50ms (ssq/dlt).
```

### DlProvider (LSTM via @tensorflow/tfjs)

```typescript
// src/lib/predict/providers/DlProvider.ts
//
// Architecture (每彩种一个):
//   Input: (sequence_length=20, maxNum) one-hot
//   Embedding(maxNum, 16)
//   LSTM(64)
//   Dense(maxNum) [logits]
//
// 依赖 (重要):
//   runtime:  @tensorflow/tfjs       (≈3MB, 框架抽象)
//   devDep:   @tensorflow/tfjs-node  (≈30MB, 原生 TF C++ 后端)
//   入口: import '@tensorflow/tfjs-node';  // 切换 backend 到原生 TF
//         import * as tf from '@tensorflow/tfjs';
//   tfjs-node 必须在 tfjs 之前 import,否则走纯 JS 后端(慢 10x)
//   部署注意: tfjs-node 含 native bindings,server 平台需匹配 (linux-x64 等)
//
// 训练 (scripts/train-lstm.ts):
//   读取 MySQL draws, 滑窗构造 L=20 序列 → 下一期为 label
//   Adam lr=1e-3, 100 epochs, cross-entropy loss
//   输出: data/models/<game>-model.json (committed)
//         data/models/<game>-weights.bin (.gitignore)
//
// 推理 (DlProvider.score):
//   Singleton lazy-load, tf.model.predict(sequence) → logits
//   normalize.ts softmax(T) 后输出概率
//
// 缺失模型 fallback: Dirichlet(1.0) 启发式 + console.warn
//                    UI 输出 badge: "LSTM 模型未加载，使用启发式替补"
//
// Version: sha256(model.json + weights.bin), 16 chars
//
// 训练入口: npm run train:lstm -- <gameCode>
//   例: npm run train:lstm -- ssq
//   全彩种并行: npm run train:lstm -- --all
//     (内部 Promise.all 启动 N 个 train task;每个 ≈5-10 分钟)
//   输出位置: data/models/<gameCode>-{model.json,weights.bin}
//   幂等: 同数据重训产生相同 artifacts
```

### BaguaProvider (独立 Tab，不进主融合)

```typescript
// src/lib/predict/providers/BaguaProvider.ts
//
// 输入: server 当前 datetime (默认), 可选手动日期
// 算法:
//   洛书九宫: 1-坎 2-坤 3-震 4-巽 5-中 6-乾 7-兑 8-艮 9-离
//   五行旺衰: 春=木旺(3,4) 夏=火旺(9) 秋=金旺(6,7) 冬=水旺(1) 季月=土旺(2,5,8)
//   时辰加权: 每个数字在不同 12 时辰 + 24 节气下有不同「能量分」
//
// 输出: top 3-5 picks (按彩种 mainPick 调整)
//
// 适用范围: 仅 3d/pl3/pl5/qxc + kl8 special (1-9)
//           ssq/dlt main (1-33/1-35): BaguaPanel 显示
//           "本彩种非数字游戏，Bagua 推荐不适用" + 禁用控件
```

## Pipeline Phases

### Phase 1 — Normalization (`normalize.ts`)

```typescript
// L1 norm (Bayes / Markov)
export function l1Normalize(scores: number[]): number[];

// 带温度 Softmax (DL logits)
export function softmaxWithTemperature(logits: number[], T: number): number[];
//   scaled = logits / max(T, 1e-5)
//   exp_vals = exp(scaled - max(scaled))  // 防溢出
//   return exp_vals / sum(exp_vals)
```

### Phase 2 — Weight Assignment (`weight.ts`)

```typescript
// 手动: 校验 sum=1, all ≥0, 透传
export function manualWeights(cfg: { bayes: number; markov: number; dl: number }):
  { bayes: number; markov: number; dl: number };

// 自适应: 基于近 K 期 Brier Score
export async function adaptiveWeights(
  db: Db,
  gameCode: GameCode,
  draws: number[][],
  providers: { bayes: ScoringProvider; markov: ScoringProvider; dl: ScoringProvider },
  gamma: number,
  K: number,
): Promise<{ bayes: number; markov: number; dl: number }>;

// Brier Score:
//   BS_m = (1/K) Σₜ Σᵢ (P_m,t(i) - y_t,i)²
//   y_t,i ∈ {0,1} 表示第 t 期号码 i 是否出现 (任意位置出现即 y=1)
//
// Adaptive weight:
//   w_m = exp(-γ · BS_m) / Σ_k exp(-γ · BS_k)
//
// 缓存策略 (重要):
//   adaptiveWeights 调用每个 provider K 次,但每次复用前次结果:
//   brierCache: Map<providerName, Map<t, number[]>>  // provider → 期次 → 概率向量
//   第一次: P_m,0 = provider.score({draws: []})       // 空历史,初始预测
//   后续:   P_m,t = provider.score({draws: draws[0..t-1]})  // 用 t 之前历史
//   总调用: 3 providers × K 次 ≈ 600 次 (K=200)
//   Bayes/Markov < 1ms each → ≈600ms
//   DL ~200ms each → ≈40000ms (有问题!)
//
// 性能修正:
//   单 predict 请求中,DL 推理只调一次 (用全 1000 期历史)
//   brierCache 中,DL 的 P_m,t 直接复用全历史预测结果 + 时间衰减修正
//     DL_full_history_pred = DlProvider.score({draws: draws[0..999]})
//     DL_backtest_pred(t) = DL_full_history_pred · e^(-(999-t)/τ_decay), τ_decay=100
//   这样 DL 只算 1 次 ≈200ms,Brier 计算即时
//
// 注意: adaptiveWeights 调用每个 provider K 次，每次重算 (K=200, 3 providers ≈ 600 calls)
//       Bayes/Markov < 1ms each → < 600ms total
//       DL ~200ms each → ~40000ms → BUG.
//       解决: 缓存 K 期内每 provider 的「一期预测」输出，复用于 Brier 计算。
//             实际只调 provider K 次: 每次 t, 用 draws[0..t-1] 预测 draws[t] → 与实际命中比对
```

**修正 (重要)**：原 spec 误算 DL 成本。adaptiveWeights 应**分摊** provider 调用 —— 每次 t 调用所有 provider，用 draws[0..t-1] 预测下一期、记录 P_m,t(i)。然后对每 m 计算 BS_m。这样 3 providers × K=200 = 600 calls ≈ 200ms（DL 主导）。预算可接受。

### Phase 3 — Ensemble Score Fusion (`fuse.ts`)

```typescript
export function fuse(
  probs: { bayes: number[]; markov: number[]; dl: number[] },
  weights: { bayes: number; markov: number; dl: number },
  lambdaSmooth: number,
): number[];
//   S_ensemble(i) = Σ_m w_m · P_m(i)
//   S_final(i) = (1-λ) · S_ensemble(i) + λ · (1/N)
//   L1 normalize S_final → return
```

### Phase 4 — Combinatorial Ranker (`combinator.ts`)

```typescript
export function generateTopCombinations(
  scores: number[],         // S_final, length N
  pickCount: number,        // e.g., 6 for ssq main
  ruleRanges: RuleRanges | null,  // null = no filter (kl8)
  ruleWeights: RuleWeights,
  topN: number,
  beamWidth?: number,       // default 100
): TopCombination[];

// 算法:
//   1. 候选池: scores 排序后取 top (pickCount + 10) (e.g., 16 for ssq)
//   2. Beam search:
//      - 初始 beam: [{combo:[], partialScore: 0}]
//      - 每步 (slot 0..pickCount-1):
//        对每个 partial combo c, 取候选池中未在 c 中的数字 x
//        新 partialScore = partialScore + ln(S_final(x))
//        (partialScore 是单调递增的累加对数和)
//        按 partialScore 排序, 剪枝到 beamWidth
//      - 终止: combo.length === pickCount
//   3. 对完整 combo 应用 rule-filter (computePenalties)
//   4. FinalScore = partialScore - Σ penalty_r
//   5. 排序 → 取 topN
//
// 边角:
//   - 若 topN 全部被 rule 过滤掉 (高 violation), 重跑 threshold=0.5x → 0.25x → 无 filter
//     (无 filter 即 violation=0,纯 partialScore 排序)
//   - 返回元数据: penalties[], partialScore, finalScore, combo
```

## Rule Filter (`rule-filter.ts`)

```typescript
export interface RuleRanges {
  hotColdRatio?: [number, number];   // e.g., [2/6, 4/6]  对 ssq
  oddEven?: [number, number];
  sumRange?: [number, number];
  span?: [number, number];
}

export function computePenalties(
  combo: number[],
  draws: number[][],         // 历史 for hot/cold (取最近 30 期)
  ranges: RuleRanges | null,
  weights: RuleWeights,
): RulePenalty[];

// hotColdRatio: combo 中 hot 数字个数 ∈ [lo, hi] (整数边界)
//   hot 定义: 在最近 30 期中出现次数 top 33% 的数字 (按 maxNum)
//   例: ssq maxNum=33, hot set = 11 个 (出现次数 ≥ 中位数 + ε)
//   cold = 出现次数 bottom 33%
//   warm = 中间
//
// oddEven: combo 中奇数个数 ∈ [lo, hi] (整数边界)
//   例: ssq [2, 4] 表示奇数 2-4 个 (即 6 中 2-4 奇)
//
// sumRange: Σ combo ∈ [lo, hi]
// span: max(combo) - min(combo) ∈ [lo, hi]
//
// violation (per rule):
//   若 actual ∈ [lo, hi]: violation = 0
//   若 actual < lo: violation = (lo - actual) / max(1, hi - lo)
//   若 actual > hi: violation = (actual - hi) / max(1, hi - lo)
//   加权后: penalty = violation · ruleWeight
//   总 FinalScore = Σ ln(S_final(c_j)) - Σ penalty_r
```

## UI 设计 (`/game/[code]/predict`)

### 页面布局

```
┌──────────────────────────────────────────────────────────────┐
│ ⚠ [恒示横幅] 仅供娱乐参考·独立随机事件·不构成投注建议       │
├──────────────────────────────────────────────────────────────┤
│ <h2>双色球 / 预测</h2>                                       │
│ [Tab: Ensemble | Bagua]                                      │
│                                                              │
│ ┌─Ensemble Panel─────────────────────────────────────────┐   │
│ │ Mode: ◉ Manual  ○ Adaptive                            │   │
│ │ Bayes      [====●====] 0.40                           │   │
│ │ Markov     [===●=====] 0.30                           │   │
│ │ DL         [====●====] 0.30   sum: 1.00 ✓             │   │
│ │ Temperature [●========] 1.0                           │   │
│ │ λ uniform   [●========] 0.05                          │   │
│ │ Top N       [10]                                      │   │
│ │                                                      │   │
│ │ ─── Adaptive (if selected) ──────────────────────     │   │
│ │ γ sensitivity [====●====] 2.0                        │   │
│ │ K lookback     [=========●] 200                       │   │
│ └──────────────────────────────────────────────────────┘   │
│                                                              │
│ [Predict]  [Reset]                                           │
│                                                              │
│ ┌─Output (post-predict)────────────────────────────────┐    │
│ │ Model versions: bayes=v1 markov=v1 dl=a1b2c3        │    │
│ │ Weights used: 0.40 / 0.30 / 0.30 (manual)            │    │
│ │                                                       │    │
│ │ ┌── Top 10 combinations ─────────────────────────┐  │    │
│ │ │ #  Combo                       Score    Penalty│  │    │
│ │ │ 1  [03,12,18,22,27,31]          −8.42   0.00  │  │    │
│ │ │ 2  [05,11,16,23,28,30]          −8.51   0.02  │  │    │
│ │ │ ...                                             │  │    │
│ │ └─────────────────────────────────────────────────┘  │    │
│ │                                                       │    │
│ │ ┌── Per-number heatmap (color = S_final score) ──┐   │    │
│ │ │ [01][02][03][04][05][06][07][08][09]            │   │    │
│ │ │ [10][11][12][13][14][15][16][17][18]            │   │    │
│ │ │ [19][20][21][22][23][24][25][26][27]            │   │    │
│ │ │ [28][29][30][31][32][33]                        │   │    │
│ │ └─────────────────────────────────────────────────┘   │    │
│ │                                                       │    │
│ │ [Copy as text]  [Reroll]                              │    │
│ │ "for entertainment only · dl=a1b2c3 · 2026-08-13"    │    │
│ └───────────────────────────────────────────────────────┘   │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│ Footer: 本算法基于统计学模型与传统数理模型生成，仅供娱乐...   │
└──────────────────────────────────────────────────────────────┘
```

### Bagua Tab (数字彩种 only)

```
┌─Bagua Panel───────────────────────────────────────────────┐
│ 起卦时刻: 2026-08-13 14:32:15                              │
│ 节气: 立秋 (金旺 → 6,7 能量高)                            │
│ 时辰: 未时 (13-15, 木气渐衰)                              │
│                                                         │
│ Top picks:                                              │
│ 1. [1, 5, 9] (能量分: 0.82)                            │
│ 2. [3, 6, 7] (能量分: 0.78)                            │
│ 3. [4, 5, 8] (能量分: 0.75)                            │
│                                                         │
│ [切换日期] (可选 date picker)                            │
└─────────────────────────────────────────────────────────┘
```

## 数据流（一次 predict 请求）

```
User /game/ssq/predict
  → adjusts sliders, picks mode, clicks "Predict"
  → PredictForm.onSubmit → POST predictAction(gameCode, WeightConfig)
  → predictAction (server, Node runtime):
      1. validate config (manual: sum=1, all ≥0; adaptive: γ>0, K≥50)
      2. SELECT numbers_main, draw_date FROM draws
           WHERE game_code=? ORDER BY draw_date DESC LIMIT 1000
      3. await Promise.all([
           BayesProvider.score(draws, maxNum),
           MarkovProvider.score(draws, maxNum),
           DlProvider.score(draws, maxNum),
         ])
         // 三个 provider 全历史预测,DL 只算一次 (~200ms)
      4. if adaptive mode:
           for t in [1..K]:        // K=200,最近 200 期回测
             history = draws[0..t-1]
             // Bayes/Markov 重算 (轻量, <1ms each)
             P_bayes_t = BayesProvider.score(history, maxNum)
             P_markov_t = MarkovProvider.score(history, maxNum)
             // DL 复用 step 3 结果,加时间衰减修正
             P_dl_t = dlPredictions · e^(-(999-t)/τ_decay), τ_decay=100
             // 与实际 draws[t] 对比,累积 Brier Score
             record (P_bayes_t, P_markov_t, P_dl_t) vs draws[t]
         else: skip
      5. weight.ts:
           mode==='manual' → manualWeights(cfg.manual)
           mode==='adaptive' → adaptiveWeights(brier_cache, gamma, K)
      6. normalize.ts: softmax(T) on DL logits only
      7. fuse.ts: S_ensemble = Σ wₘ·Pₘ; S_final = (1-λ)·S_ensemble + λ·(1/N)
      8. combinator.ts: beam search + rule filter → top N combos
      9. return PredictResult
  → client renders Top 10 table + heatmap + model version badge
```

**Compute budget**: <500ms typical
- Bayes+Markov 全历史: <10ms
- LSTM inference: 100-300ms (per request, 单次)
- Adaptive mode extra: ~200ms (Bayes/Markov 重算 K 次,DL 用 step 3 复用)
- Combinator: 50ms
- Rule filter: 50ms

## 错误处理

| Failure | Behavior |
|---|---|
| Manual weights sum ≠ 1 | Client-side live check + server re-validate; returns `{ok:false, error:'invalid_weights'}` |
| Adaptive γ ≤ 0 or K < 50 | Inline form error |
| MySQL draw query fails | `{ok:false, error:'db_error'}`; UI: "数据查询失败，请重试" |
| LSTM model file missing | DlProvider falls back to Dirichlet(1.0); UI badge "LSTM 模型未加载，使用启发式替补" |
| LSTM model corrupt | Same fallback |
| Bayes/Markov provider throws | Per-provider try/catch; redistribute weight proportionally; UI: "X 模块不可用" |
| Combo generation returns 0 | Auto-relax rule threshold (1.0x → 0.5x → 0.25x → no filter); UI: "规则阈值过低，已放宽过滤" |
| Server compute > 5s | `{ok:false, error:'compute_timeout'}`; UI: "计算超时，请重试或减少 Top N" |

**Compliance failure modes**:

- Modal dismissal: only `localStorage.disclaimerAccepted === '1'` suppresses. Clearing localStorage brings it back. No bypass.
- Top banner: collapsible, but disclaimer text always in DOM (SEO + accessibility).

## 测试覆盖

### Unit tests (`test/predict/`)

| File | Covers |
|---|---|
| `normalize.test.ts` | L1 sums to 1; softmax(T=1) standard; softmax(T>1) flatter; softmax(T<1) sharper; argmax preserved |
| `weight.test.ts` | manualWeights pass-through + sum=1; adaptiveWeights Brier ∈ [0,1]; softmax(−γ·BS) sums to 1; monotonicity |
| `fuse.test.ts` | Linear blend sums to 1; λ smoothing reduces entropy; edge cases |
| `combinator.test.ts` | Golden file (ssq 6/33); rule filter rejects out-of-range; beam-width parameter |
| `rule-filter.test.ts` | Per-game rule ranges; penalty monotonic in violation |
| `providers/BayesProvider.test.ts` | Uniform prior on empty history; Laplace smoothing; decay monotonic in t |
| `providers/MarkovProvider.test.ts` | Transition matrix row-sum=1; multi-position average; kl8 co-occurrence |
| `providers/BaguaProvider.test.ts` | Only 1-9 outputs; season weighting; ssq/dlt locked-state |
| `providers/DlProvider.test.ts` | Missing-file fallback to Dirichlet; version hash stable for same model |

### Integration tests (`test/predict/predictAction.test.ts`)

- Seeded MySQL schema + tiny LSTM fixture (2 draws, 2 epochs)
- Validates `PredictResult` shape; weightsUsed matches config; topCombinations length = topN
- Both manual + adaptive modes
- Error paths: missing model → fallback result; invalid config → `{ok:false}`; DB error → `{ok:false, error:'db_error'}`

### Property tests

- `normalize.ts`: any non-negative input → output sums to 1
- `fuse.ts`: weights (sum=1) × probs (sum=1) → `S_ensemble` sums ≤ 1, + λ uniform → `S_final` sums = 1
- `combinator.ts`: top N combos always sorted by FinalScore desc

### Out of automation

- Real LSTM training (`npm run train:lstm -- ssq`, verify `data/models/ssq-{model.json,weights.bin}`)
- Browser visual verification (heatmap colors, slider responsiveness, Modal/banner)
- Legal review of disclaimer text (not blocking)

**Coverage target**: 90%+ on `src/lib/predict/` (excluding actions).

## 文件清单

### Create

- `src/lib/predict/types.ts`
- `src/lib/predict/normalize.ts`
- `src/lib/predict/weight.ts`
- `src/lib/predict/fuse.ts`
- `src/lib/predict/combinator.ts`
- `src/lib/predict/rule-filter.ts`
- `src/lib/predict/game-meta.ts`
- `src/lib/predict/providers/BayesProvider.ts`
- `src/lib/predict/providers/MarkovProvider.ts`
- `src/lib/predict/providers/DlProvider.ts`
- `src/lib/predict/providers/BaguaProvider.ts`
- `app/game/[code]/predict/page.tsx`
- `app/game/[code]/predict/PredictClient.tsx`
- `app/game/[code]/predict/PredictForm.tsx`
- `app/game/[code]/predict/PredictOutput.tsx`
- `app/game/[code]/predict/BaguaPanel.tsx`
- `app/game/[code]/predict/Disclaimer.tsx`
- `app/game/[code]/predict/actions.ts`
- `app/game/[code]/predict/action-types.ts`
- `scripts/train-lstm.ts`
- `data/models/.gitignore` (含 `*.weights.bin`)
- `test/predict/normalize.test.ts`
- `test/predict/weight.test.ts`
- `test/predict/fuse.test.ts`
- `test/predict/combinator.test.ts`
- `test/predict/rule-filter.test.ts`
- `test/predict/predictAction.test.ts`
- `test/predict/providers/BayesProvider.test.ts`
- `test/predict/providers/MarkovProvider.test.ts`
- `test/predict/providers/BaguaProvider.test.ts`
- `test/predict/providers/DlProvider.test.ts`

### Modify

- `package.json` — `@tensorflow/tfjs` (runtime) + `@tensorflow/tfjs-node` (devDep) + `npm run train:lstm` script
- `app/globals.css` — heatmap color classes; persistent banner styles; Modal styles
- `app/layout.tsx` — 加导航 `/predict` 入口（仅登录用户？本期不登录）
- `.gitignore` — `data/models/*.weights.bin`
- `docs/DEPLOY.md` — 新增「模型部署」小节：训练 + 部署步骤

### 不动

- MySQL schema（不新增表）
- 6 维冷热分析（独立）
- 走势图（独立）
- admin 调度（独立）
- auth（admin-only，本 spec 不引入用户）

## 全局约束

- Next.js 16.3.0 + Turbopack：相对 import 不带 `.js` 后缀
- React 19：client component 必须 `'use client'`；server component 无 directive
- MySQL via mysql2（已迁移）：读取 `draws` 表，加 LIMIT 1000
- `@tensorflow/tfjs` 运行时（浏览器侧可选用，本 MVP 服务端用）
- `@tensorflow/tfjs-node` 仅 devDep（仅 `train-lstm.ts` 使用）
- `predictAction` 必须 async（与既有 settings actions 一致）
- 全局合规：所有输出 path 必须包含 disclaimer 文本（DOM 内常驻 + 复制内容时自动 prepend）
- 模型版本可观测：每次预测返回 `providerVersions.dl = sha256(model+weights)` 短哈希
- 测试覆盖率目标 90%+ on `src/lib/predict/`
- YAGNI: 不做付费 / 推送 / 限频 / 用户账号 / 客户端 tfjs 推理

## Phase 2 明确不做

- 付费推荐 / 会员 / 付费墙
- 推送通知 / 短信 / 微信
- 历史预测胜率追溯 / 报表
- 跨彩种融合（不同彩种独立训练 + 独立推理）
- 限频 / IP 限流
- 用户账号 + 跨设备持久化（localStorage 即可）
- 客户端 tfjs 推理（即时重算 UX）
- 模型 A/B 切换 UI
- 自动化训练 pipeline（CI/CD 训练；现在手动 `npm run train:lstm`）

## 数据 / 合规

- **数据来源**：MySQL `draws` 表（37K 行真实历史，ssq/dlt/3d/pl3/pl5/qxc/kl8/qlc 全覆盖）
- **模型 artifact 位置**：`data/models/<game>-{model.json,weights.bin}`，`.bin` gitignore
- **首次部署步骤**：`npm run train:lstm -- ssq`（每个彩种跑一次，约 5-10 分钟/彩种）；可全彩种并行脚本
- **合规 disclaimer 文本**：

  > 本算法基于统计学模型与传统数理模型生成，仅供数据分析与娱乐交流使用，不构成任何中奖保证或投注建议。彩票开奖为独立随机事件，历史数据无法预测未来结果。

  - 顶部恒示横幅（可折叠）
  - 首次访问 Modal（用户主动 dismiss 后 localStorage 记录）
  - 输出表格底部水印
  - 「Copy as text」自动 prepend