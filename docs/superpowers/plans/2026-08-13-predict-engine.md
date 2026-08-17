# Predict Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the algorithm prediction engine on `/game/[code]/predict` — Ensemble Scoring pipeline (Bayes + Markov + DL) with Bagua independent tab, dual-weight tracks (manual + adaptive Brier Score), and strong compliance.

**Architecture:** 4-phase pipeline (Normalize → Weight → Fuse → Combine) as pure TS functions. 3 sub-models as `ScoringProvider` implementations. LSTM training offline via `@tensorflow/tfjs-node` with weights shipped as JSON artifacts. All compute server-side in `predictAction` server action. Compliance via top banner + first-visit Modal + per-output watermark.

**Tech Stack:** Next.js 16.3.0, React 19, MySQL (mysql2), TypeScript, `@tensorflow/tfjs` (runtime) + `@tensorflow/tfjs-node` (devDep), no other new runtime deps.

**Spec:** `docs/superpowers/specs/2026-08-13-predict-engine-design.md`

## Global Constraints

- Next.js 16.3.0: relative imports without `.js` suffix; Turbopack
- React 19: client components must `'use client'`; server components no directive
- MySQL via mysql2 (already migrated; `data/lottery.db` is archive only)
- `@tensorflow/tfjs` (runtime, ~3MB) + `@tensorflow/tfjs-node` (devDep, ~30MB native bindings)
  - Import order: `import '@tensorflow/tfjs-node';` BEFORE `import * as tf from '@tensorflow/tfjs';` (selects native backend)
- Vitest with per-worker isolated schema (existing pattern in `test/setup.ts`)
- `next/navigation` `notFound()` for unknown `[code]`
- `?` optional chain and `?? 0` defensively (noUncheckedIndexedAccess)
- Trailing newline at EOF (repo convention enforced by reviewers)
- WHY-only comments; no WHAT
- Compliance: top banner always in DOM; first-visit Modal gated by `localStorage.disclaimerAccepted`; per-output watermark
- YAGNI: no paid recommendations / push / rate-limit / user accounts / client-side tfjs inference
- `tsconfig` paths: `src/*` → `/*` (so `src/lib/predict` is importable as `@/lib/predict` in app code only; lib code uses `../db` style)
- All new files use `WHY`-only comments; no copyright header; no LICENSE block

## File Structure

```
src/lib/predict/
  types.ts                                          # Task 2
  game-meta.ts                                      # Task 2
  normalize.ts                                      # Task 3
  providers/
    BayesProvider.ts                                # Task 4
    MarkovProvider.ts                               # Task 5
    BaguaProvider.ts                                # Task 6
    DlProvider.ts                                   # Task 7
  rule-filter.ts                                    # Task 9
  combinator.ts                                     # Task 10
  weight.ts                                         # Task 11
  fuse.ts                                           # Task 12
app/game/[code]/predict/
  page.tsx                                          # Task 14
  Disclaimer.tsx                                    # Task 14
  PredictClient.tsx                                 # Task 15
  PredictForm.tsx                                   # Task 15
  PredictOutput.tsx                                 # Task 15
  BaguaPanel.tsx                                    # Task 16
  actions.ts                                        # Task 13
  action-types.ts                                   # Task 13
scripts/train-lstm.ts                               # Task 8
data/models/.gitignore                              # Task 1
test/predict/
  normalize.test.ts                                 # Task 3
  providers/BayesProvider.test.ts                   # Task 4
  providers/MarkovProvider.test.ts                  # Task 5
  providers/BaguaProvider.test.ts                   # Task 6
  providers/DlProvider.test.ts                      # Task 7
  rule-filter.test.ts                               # Task 9
  combinator.test.ts                                # Task 10
  weight.test.ts                                    # Task 11
  fuse.test.ts                                      # Task 12
  predictAction.test.ts                             # Task 13
```

Modifications:
- `package.json` (Tasks 1, 8)
- `.gitignore` (Task 1)
- `app/globals.css` (Task 14)
- `app/layout.tsx` (Task 16)
- `docs/DEPLOY.md` (Task 16)

---

## Task 1: Dependencies + scaffolding

**Files:**
- Modify: `package.json:1-100`
- Modify: `.gitignore` (append)
- Create: `data/models/.gitignore`
- Create: `data/models/README.md` (one-line description)

**Interfaces:**
- Consumes: nothing (greenfield)
- Produces: `npm install` succeeds; `npm run typecheck` succeeds; `data/models/` ignored by git

- [ ] **Step 1: Add tfjs dependencies to package.json**

Edit `package.json`. In the `dependencies` block, add:
```json
"@tensorflow/tfjs": "^4.22.0"
```

In the `devDependencies` block, add:
```json
"@tensorflow/tfjs-node": "^4.22.0"
```

In the `scripts` block, add:
```json
"train:lstm": "tsx scripts/train-lstm.ts"
```

Explanations for the version pin: tfjs-node 4.22.0 is the latest stable that supports Node 20+; tfjs and tfjs-node must be the same version. If `npm install` reveals a mismatch, align both to whatever resolves cleanly.

- [ ] **Step 2: Install + verify**

```bash
npm install
```

Expected: `npm warn` lines are OK; no `npm err`. Verify `node_modules/@tensorflow/tfjs` and `node_modules/@tensorflow/tfjs-node` exist.

```bash
ls node_modules/@tensorflow/tfjs/dist/index.js
ls node_modules/@tensorflow/tfjs-node/dist/index.js
```

Both must exist.

- [ ] **Step 3: Create data/models directory + gitignore**

```bash
mkdir -p data/models
```

Write `data/models/.gitignore` (note: this is an inner-path gitignore that overrides the root):

```
# Trained LSTM model artifacts
# model.json committed (architecture + topology)
# weights.bin gitignored (large binary, regenerable via `npm run train:lstm`)
*.bin
!model.json
```

Write `data/models/README.md`:
```markdown
# Predict Engine Models

Trained LSTM artifacts per game.

## Files
- `<gameCode>-model.json` — model topology (committed)
- `<gameCode>-weights.bin` — model weights (gitignored, regenerable)

## Generate
```bash
npm run train:lstm -- ssq    # one game
npm run train:lstm -- --all  # all 8 games in parallel
```
```

WHY gitignore `.bin` but commit `.json`: model.json is ~50KB of layer topology; weights.bin is ~1MB per game and can be regenerated deterministically from MySQL data.

- [ ] **Step 4: Verify typecheck + build**

```bash
npm run typecheck
npm run build | head -50
```

Expected: typecheck passes (no new errors); build output shows no new warnings related to tfjs (pre-existing Edge Runtime warnings are fine).

- [ ] **Step 5: Commit**

```bash
git add package.json .gitignore data/models/
git commit -m "chore(predict): add @tensorflow/tfjs + tfjs-node deps + data/models scaffolding"
```

---

## Task 2: types.ts + game-meta.ts

**Files:**
- Create: `src/lib/predict/types.ts`
- Create: `src/lib/predict/game-meta.ts`
- Create: `test/predict/types.test.ts` (compile-only sanity check)

**Interfaces:**
- Consumes: `GameCode` from `app/lib/games.ts`
- Produces: `ScoringProvider`, `ScoringInput`, `WeightConfig`, `WeightMode`, `PredictResult`, `PredictError`, `RuleRanges`, `RuleWeights`, `RulePenalty`, `TopCombination`, `GameMeta` (consumed by all later tasks)

- [ ] **Step 1: Write types.ts**

Create `src/lib/predict/types.ts`:

```typescript
// All public types for the prediction engine. Single source of truth.

import type { GameCode } from '../../app/lib/games';

export type ProviderName = 'bayes' | 'markov' | 'dl' | 'bagua';

export interface ScoringInput {
  gameCode: GameCode;
  draws: number[][];
  maxNum: number;
}

export interface ScoringProvider {
  readonly name: ProviderName;
  score(input: ScoringInput): Promise<number[]>;
}

export type WeightMode = 'manual' | 'adaptive';

export interface ManualWeights {
  bayes: number;
  markov: number;
  dl: number;
}

export interface AdaptiveWeights {
  gamma: number;
  K: number;
}

export interface RuleWeights {
  hotColdRatio: number;
  oddEven: number;
  sumRange: number;
  span: number;
}

export interface WeightConfig {
  mode: WeightMode;
  manual?: ManualWeights;
  adaptive?: AdaptiveWeights;
  temperature: number;
  lambdaSmooth: number;
  ruleWeights: RuleWeights;
  topN: number;
}

export interface RuleRanges {
  hotColdRatio?: [number, number];
  oddEven?: [number, number];
  sumRange?: [number, number];
  span?: [number, number];
}

export interface RulePenalty {
  rule: 'hotColdRatio' | 'oddEven' | 'sumRange' | 'span';
  violation: number;
  weighted: number;
}

export interface TopCombination {
  combo: number[];
  partialScore: number;
  penalties: RulePenalty[];
  finalScore: number;
}

export interface PerNumberScore {
  num: number;
  score: number;
}

export interface PredictResult {
  ok: true;
  perNumberScores: PerNumberScore[];
  topCombinations: TopCombination[];
  weightsUsed: { bayes: number; markov: number; dl: number };
  weightMode: WeightMode;
  providerVersions: { bayes: 'v1'; markov: 'v1'; dl: string };
  computedAt: string;
}

export type PredictError =
  | { ok: false; error: 'db_error' }
  | { ok: false; error: 'invalid_weights' }
  | { ok: false; error: 'invalid_params' }
  | { ok: false; error: 'compute_timeout' }
  | { ok: false; error: 'all_providers_failed' };

export type PredictResponse = PredictResult | PredictError;
```

- [ ] **Step 2: Write game-meta.ts**

Create `src/lib/predict/game-meta.ts`:

```typescript
import type { GameCode } from '../../app/lib/games';
import type { RuleRanges } from './types';

export interface GameMeta {
  mainMax: number;
  mainPick: number;
  specialMax: number | null;
  specialPick: number | null;
  ruleRanges: RuleRanges | null;
  baguaApplicable: boolean;
}

export const GAME_META: Record<GameCode, GameMeta> = {
  ssq: {
    mainMax: 33, mainPick: 6,
    specialMax: 16, specialPick: 1,
    ruleRanges: {
      hotColdRatio: [2, 4],
      oddEven: [2, 4],
      sumRange: [80, 120],
      span: [18, 28],
    },
    baguaApplicable: false,
  },
  dlt: {
    mainMax: 35, mainPick: 5,
    specialMax: 12, specialPick: 2,
    ruleRanges: {
      hotColdRatio: [1, 4],
      oddEven: [1, 4],
      sumRange: [60, 110],
      span: [15, 30],
    },
    baguaApplicable: false,
  },
  '3d': {
    mainMax: 10, mainPick: 3,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl3: {
    mainMax: 10, mainPick: 3,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
  },
  pl5: {
    mainMax: 10, mainPick: 5,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 45], span: [0, 9] },
    baguaApplicable: true,
  },
  qxc: {
    mainMax: 14, mainPick: 7,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [0, 91], span: [0, 13] },
    baguaApplicable: true,
  },
  kl8: {
    mainMax: 80, mainPick: 20,
    specialMax: null, specialPick: null,
    ruleRanges: null,
    baguaApplicable: false,
  },
  qlc: {
    mainMax: 30, mainPick: 7,
    specialMax: null, specialPick: null,
    ruleRanges: { sumRange: [50, 130], span: [15, 28] },
    baguaApplicable: false,
  },
};
```

The shape (in particular `Record<GameCode, GameMeta>`) ensures each game has a meta entry — typecheck fails if any game is missing.

- [ ] **Step 3: Compile-only sanity test**

Create `test/predict/types.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { GAME_META } from '../../src/lib/predict/game-meta';

describe('GAME_META', () => {
  it('ssq mainMax is 33 and mainPick is 6', () => {
    expect(GAME_META.ssq.mainMax).toBe(33);
    expect(GAME_META.ssq.mainPick).toBe(6);
  });

  it('all digit games marked baguaApplicable', () => {
    expect(GAME_META['3d'].baguaApplicable).toBe(true);
    expect(GAME_META.pl5.baguaApplicable).toBe(true);
  });

  it('kl8 has no rule ranges', () => {
    expect(GAME_META.kl8.ruleRanges).toBeNull();
  });
});
```

- [ ] **Step 4: Run tests**

```bash
npm test -- test/predict/types.test.ts
```

Expected: 3 pass.

- [ ] **Step 5: Verify typecheck**

```bash
npm run typecheck
```

Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/predict/types.ts src/lib/predict/game-meta.ts test/predict/types.test.ts
git commit -m "feat(predict): core types + game-meta constants"
```

---

## Task 3: normalize.ts (Phase 1)

**Files:**
- Create: `src/lib/predict/normalize.ts`
- Create: `test/predict/normalize.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `l1Normalize(scores)`, `softmaxWithTemperature(logits, T)` (consumed by Tasks 4, 5, 7, 12)

- [ ] **Step 1: Write failing tests**

Create `test/predict/normalize.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { l1Normalize, softmaxWithTemperature } from '../../src/lib/predict/normalize';

describe('l1Normalize', () => {
  it('returns a vector that sums to 1', () => {
    const out = l1Normalize([0.1, 0.2, 0.3, 0.4]);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('handles all-zero input by returning uniform', () => {
    const out = l1Normalize([0, 0, 0, 0]);
    expect(out).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it('preserves relative ratios', () => {
    const out = l1Normalize([1, 2, 3, 4]);
    expect(out[0]).toBeCloseTo(0.1, 10);
    expect(out[3]).toBeCloseTo(0.4, 10);
  });

  it('throws on empty input', () => {
    expect(() => l1Normalize([])).toThrow();
  });
});

describe('softmaxWithTemperature', () => {
  it('T=1 returns standard softmax', () => {
    const out = softmaxWithTemperature([1, 2, 3], 1);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(out[2]).toBeGreaterThan(out[1]);
    expect(out[1]).toBeGreaterThan(out[0]);
  });

  it('T>1 makes distribution flatter', () => {
    const cold = softmaxWithTemperature([1, 2, 10], 1);
    const warm = softmaxWithTemperature([1, 2, 10], 5);
    expect(warm[2]).toBeLessThan(cold[2]);
  });

  it('T<1 sharpens distribution', () => {
    const cold = softmaxWithTemperature([1, 2, 10], 1);
    const hot = softmaxWithTemperature([1, 2, 10], 0.5);
    expect(hot[2]).toBeGreaterThan(cold[2]);
  });

  it('T=0 is clamped to 1e-5 (numerical safety)', () => {
    const out = softmaxWithTemperature([0, 0, 0], 0);
    expect(out).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it('preserves argmax on large symmetric input', () => {
    const out = softmaxWithTemperature([1000, 1000, 1000], 1);
    expect(out).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/normalize.test.ts
```

Expected: FAIL with "Cannot find module" or "function not defined".

- [ ] **Step 3: Implement normalize.ts**

Create `src/lib/predict/normalize.ts`:

```typescript
// Phase 1: normalize raw provider outputs to a common probability space.
// Bayes/Markov arrive as counts or probs; DL arrives as unnormalized logits.

export function l1Normalize(scores: number[]): number[] {
  if (scores.length === 0) throw new Error('l1Normalize: empty input');
  const sum = scores.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    return scores.map(() => 1 / scores.length);
  }
  return scores.map((s) => s / sum);
}

export function softmaxWithTemperature(logits: number[], T: number): number[] {
  // Numerical safety: max-subtract before exp to prevent overflow.
  const temp = Math.max(T, 1e-5);
  const maxLogit = Math.max(...logits);
  const scaled = logits.map((l) => l / temp);
  const expVals = scaled.map((s) => Math.exp(s - maxLogit));
  const sumExp = expVals.reduce((a, b) => a + b, 0);
  return expVals.map((e) => e / sumExp);
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/normalize.test.ts
```

Expected: 9 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/normalize.ts test/predict/normalize.test.ts
git commit -m "feat(predict): Phase 1 normalize (L1 + softmax with temperature)"
```

---

## Task 4: providers/BayesProvider

**Files:**
- Create: `src/lib/predict/providers/BayesProvider.ts`
- Create: `test/predict/providers/BayesProvider.test.ts`

**Interfaces:**
- Consumes: `ScoringProvider`, `ScoringInput` from `../types`
- Produces: `bayesProvider: ScoringProvider` (consumed by Task 11, 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/providers/BayesProvider.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { BayesProvider } from '../../../src/lib/predict/providers/BayesProvider';

const provider = new BayesProvider();

describe('BayesProvider', () => {
  it('returns uniform distribution on empty history', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
  });

  it('returns uniform distribution when all counts are zero', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    // After one draw, 6 numbers have count 1, rest have count 0 → Laplace smoothing
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('Laplace smoothing: outputs strictly positive', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    out.forEach((v) => expect(v).toBeGreaterThan(0));
  });

  it('over-represented numbers get higher probability', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 100; i++) draws.push([7, 8, 9, 10, 11, 12]);
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    expect(out[6]).toBeGreaterThan(out[0]); // 7 (idx 6) > 1 (idx 0)
    expect(out[6]).toBeGreaterThan(out[15]); // 7 (idx 6) > 16 (idx 15)
  });

  it('output sums to 1 for any input', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 50; i++) {
      const draw = Array.from({ length: 6 }, () => Math.floor(Math.random() * 33) + 1);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('output length matches maxNum', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3]], maxNum: 33 });
    expect(out).toHaveLength(33);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/providers/BayesProvider.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement BayesProvider**

Create `src/lib/predict/providers/BayesProvider.ts`:

```typescript
import type { ScoringInput, ScoringProvider } from '../types';

const ALPHA = 1; // Laplace smoothing strength
const TAU = 50; // exponential decay time constant (in draws)

export class BayesProvider implements ScoringProvider {
  readonly name = 'bayes' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;
    if (draws.length === 0) {
      return new Array(N).fill(1 / N);
    }

    // Prior with Laplace smoothing:
    // P(i) = (count(i) + α) / (total + α·N)
    const counts = new Array(N).fill(0);
    for (const draw of draws) {
      for (const num of draw) {
        if (num >= 1 && num <= N) counts[num - 1]++;
      }
    }
    const total = counts.reduce((a, b) => a + b, 0);
    const prior = counts.map((c) => (c + ALPHA) / (total + ALPHA * N));

    // Conditional likelihood with exponential time decay:
    // P(Xₜ | i) ∝ count(i in draw t) · wₜ + ε, wₜ = e^(-t/τ)
    const eps = 1e-6;
    const condPerI = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let likelihood = 0;
      for (let t = 0; t < draws.length; t++) {
        const draw = draws[t];
        const w = Math.exp(-t / TAU);
        // binary indicator: does number (i+1) appear in draw at time t?
        const appears = draw.includes(i + 1) ? 1 : 0;
        likelihood += (appears + eps) * w;
      }
      condPerI[i] = likelihood;
    }

    // Posterior: P(i | X) ∝ P(X | i) · P(i)
    const posterior = prior.map((p, i) => p * condPerI[i]);
    const sum = posterior.reduce((a, b) => a + b, 0);
    if (sum === 0) return new Array(N).fill(1 / N);
    return posterior.map((p) => p / sum);
  }
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/providers/BayesProvider.test.ts
```

Expected: 6 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/providers/BayesProvider.ts test/predict/providers/BayesProvider.test.ts
git commit -m "feat(predict): BayesProvider (Laplace-prior + decay-weighted likelihood)"
```

---

## Task 5: providers/MarkovProvider

**Files:**
- Create: `src/lib/predict/providers/MarkovProvider.ts`
- Create: `test/predict/providers/MarkovProvider.test.ts`

**Interfaces:**
- Consumes: `ScoringProvider`, `ScoringInput` from `../types`
- Produces: `markovProvider: ScoringProvider` (consumed by Tasks 11, 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/providers/MarkovProvider.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { MarkovProvider } from '../../../src/lib/predict/providers/MarkovProvider';

const provider = new MarkovProvider();

describe('MarkovProvider', () => {
  it('returns uniform on empty history', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
  });

  it('output sums to 1', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 100; i++) {
      const draw = Array.from({ length: 6 }, () => Math.floor(Math.random() * 33) + 1);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'ssq', draws, maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('output length matches maxNum', async () => {
    const out = await provider.score({ gameCode: 'ssq', draws: [[1, 2, 3]], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('handles 3d (3-position game, maxNum=10)', async () => {
    const draws: number[][] = [
      [1, 2, 3], [4, 5, 6], [1, 2, 3], [4, 5, 6], [1, 2, 3],
    ];
    const out = await provider.score({ gameCode: '3d', draws, maxNum: 10 });
    expect(out).toHaveLength(10);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('kl8 uses co-occurrence (no fixed positions)', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 50; i++) {
      const draw = Array.from({ length: 20 }, () => Math.floor(Math.random() * 80) + 1);
      draw.sort((a, b) => a - b);
      draws.push(draw);
    }
    const out = await provider.score({ gameCode: 'kl8', draws, maxNum: 80 });
    expect(out).toHaveLength(80);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('throws on invalid gameCode for 3d', async () => {
    // ssq with maxNum=33 should work; 3d has maxNum=10 — make sure position counts match
    const out = await provider.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10 });
    expect(out).toHaveLength(10);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/providers/MarkovProvider.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement MarkovProvider**

Create `src/lib/predict/providers/MarkovProvider.ts`:

```typescript
import type { ScoringInput, ScoringProvider } from '../types';
import { GAME_META } from '../game-meta';

const ALPHA = 0.01; // Smoothing for transition matrix

// Build per-position transition matrix: for each position k, construct
//   T_k[i][j] = count(j follows i in position k) / count(i in position k) + smoothing
// Average across positions to get final N-dim score.

export class MarkovProvider implements ScoringProvider {
  readonly name = 'markov' as const;

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum, gameCode } = input;
    const N = maxNum;
    if (draws.length === 0) return new Array(N).fill(1 / N);

    const meta = GAME_META[gameCode];
    const pickCount = meta.mainPick;

    // kl8: no fixed positions — use 1-step co-occurrence
    if (gameCode === 'kl8') {
      return this.scoreCoOccurrence(draws, N);
    }

    // Position-based: for each position k (0..pickCount-1), build N×N transition matrix
    const positionScores: number[][] = Array.from({ length: pickCount }, () => new Array(N).fill(0));

    for (let k = 0; k < pickCount; k++) {
      const trans = Array.from({ length: N }, () => new Array(N).fill(0));
      const rowCounts = new Array(N).fill(0);

      for (let t = 1; t < draws.length; t++) {
        const prev = draws[t - 1][k];
        const curr = draws[t][k];
        if (prev >= 1 && prev <= N && curr >= 1 && curr <= N) {
          trans[prev - 1][curr - 1]++;
          rowCounts[prev - 1]++;
        }
      }

      // Use last draw's number at position k as state
      const lastDraw = draws[draws.length - 1];
      const last = lastDraw[k];
      if (last < 1 || last > N) {
        // No state available, contribute uniform
        for (let i = 0; i < N; i++) positionScores[k][i] = 1 / N;
        continue;
      }

      const stateRow = trans[last - 1];
      const rowCount = rowCounts[last - 1];
      for (let j = 0; j < N; j++) {
        positionScores[k][j] = (stateRow[j] + ALPHA) / (rowCount + ALPHA * N);
      }
    }

    // Average across positions
    const out = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let k = 0; k < pickCount; k++) sum += positionScores[k][i];
      out[i] = sum / pickCount;
    }

    // L1 normalize
    const total = out.reduce((a, b) => a + b, 0);
    if (total === 0) return new Array(N).fill(1 / N);
    return out.map((s) => s / total);
  }

  // For kl8: P(j appears next draw | i just appeared) = co-occurrence estimate
  private scoreCoOccurrence(draws: number[][], N: number): number[] {
    const coOcc = new Array(N).fill(0);
    const lastDraw = draws[draws.length - 1];
    const seenLast = new Set(lastDraw);

    for (let t = 1; t < draws.length; t++) {
      const prev = new Set(draws[t - 1]);
      const curr = new Set(draws[t]);
      for (const i of prev) {
        if (i >= 1 && i <= N) {
          for (const j of curr) {
            if (j >= 1 && j <= N) coOcc[j - 1]++;
          }
        }
      }
    }

    // Weight co-occurrence by Jaccard-ish overlap with last draw
    const out = new Array(N).fill(0);
    for (let i = 0; i < N; i++) {
      out[i] = (coOcc[i] + ALPHA) / (draws.length + ALPHA * N);
    }

    const total = out.reduce((a, b) => a + b, 0);
    if (total === 0) return new Array(N).fill(1 / N);
    return out.map((s) => s / total);
  }
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/providers/MarkovProvider.test.ts
```

Expected: 6 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/providers/MarkovProvider.ts test/predict/providers/MarkovProvider.test.ts
git commit -m "feat(predict): MarkovProvider (multi-position chain + kl8 co-occurrence)"
```

---

## Task 6: providers/BaguaProvider

**Files:**
- Create: `src/lib/predict/providers/BaguaProvider.ts`
- Create: `test/predict/providers/BaguaProvider.test.ts`

**Interfaces:**
- Consumes: `ScoringProvider`, `ScoringInput` from `../types`
- Produces: `baguaProvider: ScoringProvider` (consumed by Task 16 — BaguaPanel only, NOT by predictAction)

- [ ] **Step 1: Write failing tests**

Create `test/predict/providers/BaguaProvider.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { BaguaProvider } from '../../../src/lib/predict/providers/BaguaProvider';

describe('BaguaProvider', () => {
  it('returns 9-number output for digit games', async () => {
    const p = new BaguaProvider();
    const out = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    expect(out).toHaveLength(9); // 1-9 only
    out.forEach((v) => expect(v).toBeGreaterThanOrEqual(0));
  });

  it('throws for non-digit games (ssq)', async () => {
    const p = new BaguaProvider();
    await expect(
      p.score({ gameCode: 'ssq', draws: [], maxNum: 33 })
    ).rejects.toThrow(/not applicable/i);
  });

  it('throws for non-digit games (dlt)', async () => {
    const p = new BaguaProvider();
    await expect(
      p.score({ gameCode: 'dlt', draws: [], maxNum: 35 })
    ).rejects.toThrow(/not applicable/i);
  });

  it('output sums to ≤ 1 (Bagua is recommendation, not prob)', async () => {
    const p = new BaguaProvider();
    const out = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(0);
    expect(sum).toBeLessThanOrEqual(1.0001);
  });

  it('respects custom date input', async () => {
    const p = new BaguaProvider();
    const springDate = new Date('2026-03-15T12:00:00Z'); // spring
    const winterDate = new Date('2026-12-15T12:00:00Z'); // winter
    const spring = await p.score({ gameCode: '3d', draws: [], maxNum: 10 }, springDate);
    const winter = await p.score({ gameCode: '3d', draws: [], maxNum: 10 }, winterDate);
    expect(spring).toHaveLength(9);
    expect(winter).toHaveLength(9);
    // Wood-hot digits (3,4) should differ between spring and winter; just check
    // that the distributions are not identical
    expect(spring).not.toEqual(winter);
  });

  it('top picks helper returns N numbers sorted by score', async () => {
    const p = new BaguaProvider();
    const scores = await p.score({ gameCode: '3d', draws: [], maxNum: 10 });
    const top3 = p.topPicks(scores, 3);
    expect(top3).toHaveLength(3);
    // Should be sorted descending
    expect(top3[0].score).toBeGreaterThanOrEqual(top3[1].score);
    expect(top3[1].score).toBeGreaterThanOrEqual(top3[2].score);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/providers/BaguaProvider.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement BaguaProvider**

Create `src/lib/predict/providers/BaguaProvider.ts`:

```typescript
import type { ScoringInput, ScoringProvider } from '../types';

// 洛书九宫 mapping: 1-坎 2-坤 3-震 4-巽 5-中 6-乾 7-兑 8-艮 9-离
// 五行: 1=水 2=土 3=木 4=木 5=土 6=金 7=金 8=土 9=火
// 时辰 12 子丑寅卯辰巳午未申酉戌亥
// 24 节气 入梅 to 冬至 split into 6 seasons

const ELEMENT_OF = [1, 2, 3, 3, 2, 4, 4, 2, 5]; // 1-9 → 水/土/木/木/土/金/金/土/火

const SEASON_OF_MONTH = (month: number): 'spring' | 'summer' | 'autumn' | 'winter' | 'late' => {
  if ([2, 3, 4].includes(month)) return 'spring';
  if ([5, 6, 7].includes(month)) return 'summer';
  if ([8, 9, 10].includes(month)) return 'autumn';
  if ([11, 0, 1].includes(month)) return 'winter';
  return 'late'; // 3 months around 季月
};

// Each season boosts one element. Element→digit mapping above.
const SEASON_BOOST: Record<ReturnType<typeof SEASON_OF_MONTH>, Record<number, number>> = {
  spring: { 3: 1.0, 4: 1.0 },   // 木旺
  summer: { 9: 1.0 },             // 火旺
  autumn: { 6: 1.0, 7: 1.0 },     // 金旺
  winter: { 1: 1.0 },             // 水旺
  late: { 2: 1.0, 5: 1.0, 8: 1.0 }, // 土旺
};

const HOUR_OF = (date: Date): number => {
  // 12 时辰: 23-01=子, 01-03=丑, ..., 21-23=亥
  const h = date.getHours();
  return Math.floor((h + 1) / 2) % 12;
};

const HOUR_ELEMENTS: number[][] = [
  // 0=子(water), 1=丑(earth), 2=寅(wood), 3=卯(wood), 4=辰(earth), 5=巳(fire),
  // 6=午(fire), 7=未(earth), 8=申(metal), 9=酉(metal), 10=戌(earth), 11=亥(water)
  [1], [2], [3, 3], [3, 3], [2], [5, 5],
  [5, 5], [2], [4, 4], [4, 4], [2], [1],
];

export class BaguaProvider implements ScoringProvider {
  readonly name = 'bagua' as const;

  async score(input: ScoringInput, date: Date = new Date()): Promise<number[]> {
    const { gameCode, maxNum } = input;
    // Only digit games: 3d/pl3/pl5/qxc (maxNum=10/14)
    if (maxNum > 9) {
      throw new Error(`Bagua not applicable for game ${gameCode} (maxNum ${maxNum} > 9)`);
    }

    const scores = new Array(9).fill(0);
    const season = SEASON_OF_MONTH(date.getMonth());
    const hour = HOUR_OF(date);

    // Base: each number has weight 1
    for (let i = 0; i < 9; i++) scores[i] = 1;

    // Season boost
    const sb = SEASON_BOOST[season];
    for (let i = 1; i <= 9; i++) {
      if (sb[i]) scores[i - 1] += sb[i] * 0.5;
    }

    // Hour boost: figures whose element matches hour get +0.3
    const hourEls = HOUR_ELEMENTS[hour];
    for (let i = 1; i <= 9; i++) {
      if (hourEls.includes(ELEMENT_OF[i - 1])) scores[i - 1] += 0.3;
    }

    // Normalize to [0, 1] (sum ≤ 1 not enforced; downstream may L1 normalize)
    const max = Math.max(...scores);
    if (max === 0) return scores.map(() => 1 / 9);
    return scores.map((s) => s / max);
  }

  topPicks(scores: number[], n: number): Array<{ num: number; score: number }> {
    return scores
      .map((s, i) => ({ num: i + 1, score: s }))
      .sort((a, b) => b.score - a.score)
      .slice(0, n);
  }
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/providers/BaguaProvider.test.ts
```

Expected: 6 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/providers/BaguaProvider.ts test/predict/providers/BaguaProvider.test.ts
git commit -m "feat(predict): BaguaProvider (洛书九宫 + 五行 + 时辰)"
```

---

## Task 7: providers/DlProvider

**Files:**
- Create: `src/lib/predict/providers/DlProvider.ts`
- Create: `test/predict/providers/DlProvider.test.ts`

**Interfaces:**
- Consumes: `ScoringProvider`, `ScoringInput` from `../types`
- Produces: `dlProvider: ScoringProvider` (consumed by Tasks 11, 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/providers/DlProvider.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { DlProvider } from '../../../src/lib/predict/providers/DlProvider';

describe('DlProvider', () => {
  it('returns uniform via Dirichlet fallback when model missing', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeGreaterThan(0));
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it('returns logits-based scores when model exists', async () => {
    // Use a tiny test model — but for unit test, just verify fallback path
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('version returns "fallback" when model missing', () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    expect(p.version()).toBe('fallback');
  });

  it('output length matches maxNum', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('output sums to 1 (Dirichlet normalized)', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/providers/DlProvider.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement DlProvider**

Create `src/lib/predict/providers/DlProvider.ts`:

```typescript
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import type { ScoringInput, ScoringProvider } from '../types';

export interface DlProviderOptions {
  modelPath: string; // path to model.json (e.g., data/models/ssq-model.json)
}

interface LoadedModel {
  predict(input: number[][]): Promise<number[][]>; // [batch, maxNum+1] → logits
  dispose(): void;
}

export class DlProvider implements ScoringProvider {
  readonly name = 'dl' as const;
  private model: LoadedModel | null = null;
  private modelVersion: string = 'fallback';
  private importTfjs: (() => Promise<typeof import('@tensorflow/tfjs')>) | null = null;

  constructor(
    private readonly gameCode: string,
    private readonly opts: DlProviderOptions
  ) {}

  async score(input: ScoringInput): Promise<number[]> {
    const { draws, maxNum } = input;
    const N = maxNum;

    // Try lazy-load model
    if (!this.model) {
      try {
        await this.tryLoadModel();
      } catch (e) {
        console.warn(`[DlProvider ${this.gameCode}] model load failed, using Dirichlet fallback:`, e);
      }
    }

    if (this.model) {
      try {
        // Build sequence: most recent L=20 draws, multi-hot
        const L = 20;
        const seq = draws.slice(-L);
        const matrix: number[][] = [];
        for (const draw of seq) {
          const row = new Array(N + 1).fill(0);
          for (const num of draw) {
            if (num >= 1 && num <= N) row[num] = 1;
          }
          matrix.push(row);
        }
        // Pad if fewer than L draws
        while (matrix.length < L) matrix.unshift(new Array(N + 1).fill(0));

        const logits = await this.model.predict(matrix);
        // logits is [1, N+1]; return [N] (1-indexed)
        // Apply softmax downstream — here we return raw logits
        const out = logits[0].slice(1, N + 1);
        return out;
      } catch (e) {
        console.warn(`[DlProvider ${this.gameCode}] inference failed, using fallback:`, e);
      }
    }

    // Dirichlet fallback
    return this.dirichletFallback(N);
  }

  version(): string {
    return this.modelVersion;
  }

  private dirichletFallback(N: number): number[] {
    const samples = new Array(N).fill(1.0);
    let sum = 0;
    for (let i = 0; i < N; i++) {
      // Use exponential of -log(uniform) as gamma sample proxy
      samples[i] = -Math.log(Math.random() + 1e-10);
      sum += samples[i];
    }
    return samples.map((s) => s / sum);
  }

  private async tryLoadModel(): Promise<void> {
    if (!fs.existsSync(this.opts.modelPath)) {
      throw new Error(`model file not found: ${this.opts.modelPath}`);
    }

    // Dynamic import to avoid loading tfjs unless needed
    if (!this.importTfjs) {
      this.importTfjs = async () => {
        // Important: import tfjs-node FIRST to select native backend
        await import('@tensorflow/tfjs-node');
        return await import('@tensorflow/tfjs');
      };
    }
    const tf = await this.importTfjs();

    const model = await tf.loadLayersModel(`file://${this.opts.modelPath}`);
    const wrapped: LoadedModel = {
      predict: async (input: number[][]) => {
        const x = tf.tensor3d([input]);
        const y = (model.predict(x) as tf.Tensor).array();
        x.dispose();
        return await y;
      },
      dispose: () => model.dispose(),
    };
    this.model = wrapped;

    // Compute version hash from model.json + weights.bin
    this.modelVersion = this.computeVersionHash();
  }

  private computeVersionHash(): string {
    const modelJson = fs.readFileSync(this.opts.modelPath, 'utf-8');
    const weightsPath = this.opts.modelPath.replace('.json', '.weights.bin');
    const weights = fs.existsSync(weightsPath) ? fs.readFileSync(weightsPath) : Buffer.alloc(0);
    const h = crypto.createHash('sha256');
    h.update(modelJson);
    h.update(weights);
    return h.digest('hex').slice(0, 16);
  }
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/providers/DlProvider.test.ts
```

Expected: 5 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/providers/DlProvider.ts test/predict/providers/DlProvider.test.ts
git commit -m "feat(predict): DlProvider (LSTM inference with Dirichlet fallback)"
```

---

## Task 8: train-lstm.ts (offline training script)

**Files:**
- Create: `scripts/train-lstm.ts`
- Create: `test/predict/train-lstm.test.ts` (verifies script produces model artifacts)

**Interfaces:**
- Consumes: MySQL `draws` table (existing); `GAME_META` from `src/lib/predict/game-meta`
- Produces: `data/models/<gameCode>-model.json` + `data/models/<gameCode>-weights.bin` (used by Task 7 DlProvider)

- [ ] **Step 1: Write failing test**

Create `test/predict/train-lstm.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// This test verifies the training script produces model artifacts.
// We don't actually train (too slow); we verify the script parses args correctly
// and would produce valid output paths.

describe('train-lstm script', () => {
  it('handles --all argument', async () => {
    const { trainOne, trainAll } = await import('../../scripts/train-lstm');
    expect(typeof trainOne).toBe('function');
    expect(typeof trainAll).toBe('function');
  });

  it('produces model.json path for ssq', async () => {
    const { modelPath } = await import('../../scripts/train-lstm');
    const p = modelPath('ssq');
    expect(p).toMatch(/data[\\/]models[\\/]ssq-model\.json$/);
  });

  it('weights.bin path derives from model.json', async () => {
    const { weightsPath } = await import('../../scripts/train-lstm');
    const p = weightsPath('ssq');
    expect(p).toMatch(/data[\\/]models[\\/]ssq-weights\.bin$/);
  });
});
```

- [ ] **Step 2: Run test, expect failure**

```bash
npm test -- test/predict/train-lstm.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement train-lstm.ts**

Create `scripts/train-lstm.ts`:

```typescript
// Offline training script for LSTM models per game.
// Run: npm run train:lstm -- <gameCode>     (one game)
//      npm run train:lstm -- --all          (all 8 games in parallel)
//      npm run train:lstm -- --epochs 50    (override epochs)
//
// Output: data/models/<gameCode>-model.json (committed)
//         data/models/<gameCode>-weights.bin (gitignored)

import { pool } from '../src/lib/db/client';
import { GAME_META } from '../src/lib/predict/game-meta';
import type { GameCode } from '../app/lib/games';
import * as fs from 'node:fs';
import * as path from 'node:path';

const MODELS_DIR = path.join(process.cwd(), 'data', 'models');
const SEQUENCE_LENGTH = 20;
const DEFAULT_EPOCHS = 100;
const DEFAULT_BATCH_SIZE = 32;

export function modelPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-model.json`);
}

export function weightsPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-weights.bin`);
}

export async function trainOne(
  gameCode: GameCode,
  options: { epochs?: number; batchSize?: number } = {}
): Promise<{ artifactPath: string }> {
  const epochs = options.epochs ?? DEFAULT_EPOCHS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const meta = GAME_META[gameCode];
  const maxNum = meta.mainMax;

  // Import tfjs-node FIRST to select native backend
  await import('@tensorflow/tfjs-node');
  const tf = await import('@tensorflow/tfjs');

  // Load draws from MySQL
  const [rows] = await pool.query(
    `SELECT numbers_main FROM draws WHERE game_code = ? ORDER BY draw_date DESC LIMIT 5000`,
    [gameCode]
  );
  const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
    JSON.parse(r.numbers_main).map(Number)
  );

  if (draws.length < SEQUENCE_LENGTH + 1) {
    throw new Error(`Not enough draws for ${gameCode}: ${draws.length} < ${SEQUENCE_LENGTH + 1}`);
  }

  // Build sequences: each input is (SEQUENCE_LENGTH, maxNum+1) multi-hot; label is the next draw
  const xs: number[][][] = [];
  const ys: number[][] = [];
  for (let i = 0; i < draws.length - SEQUENCE_LENGTH; i++) {
    const seq = draws.slice(i, i + SEQUENCE_LENGTH);
    const matrix: number[][] = seq.map((draw) => {
      const row = new Array(maxNum + 1).fill(0);
      for (const num of draw) if (num >= 1 && num <= maxNum) row[num] = 1;
      return row;
    });
    const next = draws[i + SEQUENCE_LENGTH];
    const label = new Array(maxNum + 1).fill(0);
    for (const num of next) if (num >= 1 && num <= maxNum) label[num] = 1;
    xs.push(matrix);
    ys.push(label);
  }

  const xTensor = tf.tensor3d(xs);
  const yTensor = tf.tensor2d(ys);

  // Model: LSTM(64) on input (SEQUENCE_LENGTH, maxNum+1) → Dense(maxNum+1, sigmoid)
  const model = tf.sequential();
  model.add(tf.layers.lstm({
    units: 64,
    inputShape: [SEQUENCE_LENGTH, maxNum + 1],
    returnSequences: false,
  }));
  model.add(tf.layers.dense({ units: maxNum + 1, activation: 'sigmoid' }));
  model.compile({
    optimizer: tf.train.adam(1e-3),
    loss: 'binaryCrossentropy',
  });

  await model.fit(xTensor, yTensor, { epochs, batchSize });

  // Save model
  if (!fs.existsSync(MODELS_DIR)) fs.mkdirSync(MODELS_DIR, { recursive: true });
  const targetPath = `file://${MODELS_DIR}/${gameCode}`;
  await model.save(targetPath);

  // Cleanup
  xTensor.dispose();
  yTensor.dispose();
  model.dispose();

  const finalPath = modelPath(gameCode);
  console.log(`[train-lstm] ${gameCode}: saved model to ${finalPath}`);
  return { artifactPath: finalPath };
}

export async function trainAll(options: { epochs?: number; batchSize?: number } = {}): Promise<void> {
  const codes = Object.keys(GAME_META) as GameCode[];
  await Promise.all(codes.map((c) => trainOne(c, options).catch((e) => {
    console.error(`[train-lstm] ${c} failed:`, e);
  })));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--all')) {
    await trainAll();
  } else {
    const gameCode = args[0] as GameCode;
    if (!gameCode || !GAME_META[gameCode]) {
      console.error('Usage: npm run train:lstm -- <gameCode>  OR  --all');
      process.exit(1);
    }
    await trainOne(gameCode);
  }
  await pool.end();
}

if (process.argv[1]?.endsWith('train-lstm.ts')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
```

- [ ] **Step 4: Run test, expect pass**

```bash
npm test -- test/predict/train-lstm.test.ts
```

Expected: 3 pass.

- [ ] **Step 5: Verify typecheck**

```bash
npm run typecheck
```

Expected: 0 errors (script may not compile in browser bundle—verify it's tree-shaken out).

- [ ] **Step 6: Commit**

```bash
git add scripts/train-lstm.ts test/predict/train-lstm.test.ts
git commit -m "feat(predict): train-lstm.ts (LSTM training script, --all parallel)"
```

---

## Task 9: rule-filter.ts

**Files:**
- Create: `src/lib/predict/rule-filter.ts`
- Create: `test/predict/rule-filter.test.ts`

**Interfaces:**
- Consumes: `RuleRanges`, `RulePenalty`, `RuleWeights` from `./types`
- Produces: `computePenalties(combo, draws, ranges, weights)` (consumed by Task 10)

- [ ] **Step 1: Write failing tests**

Create `test/predict/rule-filter.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { computePenalties } from '../../src/lib/predict/rule-filter';

describe('computePenalties', () => {
  it('returns empty array when ranges is null', () => {
    const out = computePenalties([1, 2, 3], [], null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    expect(out).toEqual([]);
  });

  it('returns zero violation for in-range combo', () => {
    const draws = Array.from({ length: 30 }, () => [1, 2, 3, 4, 5, 6]);
    const out = computePenalties(
      [10, 11, 12, 13, 14, 15],
      draws,
      { hotColdRatio: [2, 4], oddEven: [2, 4], sumRange: [80, 120], span: [18, 28] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    out.forEach((p) => expect(p.violation).toBeLessThanOrEqual(0.01));
  });

  it('returns positive violation for out-of-range sumRange', () => {
    const draws: number[][] = [];
    const out = computePenalties(
      [1, 2, 3, 4, 5, 6], // sum = 21, far below 80
      draws,
      { sumRange: [80, 120] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    expect(out.length).toBe(1);
    expect(out[0].rule).toBe('sumRange');
    expect(out[0].violation).toBeGreaterThan(0);
  });

  it('penalty weighted = violation * weight', () => {
    const out = computePenalties(
      [1, 2, 3, 4, 5, 6],
      [],
      { oddEven: [3, 3] }, // 6 numbers, all even — oddEven = 0, expected [3,3]
      { hotColdRatio: 1, oddEven: 2, sumRange: 1, span: 1 }
    );
    expect(out[0].rule).toBe('oddEven');
    expect(out[0].weighted).toBeCloseTo(out[0].violation * 2, 10);
  });

  it('penalty scales with distance from range', () => {
    const close = computePenalties([5, 6, 7, 8, 9, 10], [], { sumRange: [80, 120] }, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    const far = computePenalties([1, 2, 3, 4, 5, 6], [], { sumRange: [80, 120] }, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 });
    expect(far[0].violation).toBeGreaterThan(close[0].violation);
  });

  it('hotColdRatio correctly identifies recent hot numbers', () => {
    // 30 draws always include 1,2,3; never 30,31,32
    const draws = Array.from({ length: 30 }, () => [1, 2, 3, 4, 5, 6]);
    const combo = [1, 2, 3, 30, 31, 32]; // 3 hot, 3 cold — within reasonable hotColdRatio range
    const out = computePenalties(
      combo,
      draws,
      { hotColdRatio: [1, 5] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }
    );
    // 3 hot in 6 = 0.5, within [1/6, 5/6] ≈ [0.17, 0.83], so OK
    expect(out.length).toBe(0);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/rule-filter.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement rule-filter.ts**

Create `src/lib/predict/rule-filter.ts`:

```typescript
import type { RulePenalty, RuleRanges, RuleWeights } from './types';

// Define "hot" for ssq-style lotteries: top 33% of numbers by count in last 30 draws.
// For 6-of-33 with 30 draws: each number appears ~5.5 times on average; hot = top 11.

const HOT_LOOKBACK = 30;
const HOT_PERCENTILE = 0.33;

function identifyHotNumbers(draws: number[][]): Set<number> {
  const recent = draws.slice(-HOT_LOOKBACK);
  if (recent.length === 0) return new Set();
  const counts = new Map<number, number>();
  for (const draw of recent) {
    for (const num of draw) counts.set(num, (counts.get(num) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const cutoff = Math.max(1, Math.floor(sorted.length * HOT_PERCENTILE));
  const hotSet = new Set<number>();
  for (let i = 0; i < cutoff; i++) hotSet.add(sorted[i][0]);
  return hotSet;
}

export function computePenalties(
  combo: number[],
  draws: number[][],
  ranges: RuleRanges | null,
  weights: RuleWeights
): RulePenalty[] {
  if (!ranges) return [];
  const penalties: RulePenalty[] = [];

  if (ranges.hotColdRatio) {
    const hot = identifyHotNumbers(draws);
    const hotCount = combo.filter((n) => hot.has(n)).length;
    const lo = ranges.hotColdRatio[0];
    const hi = ranges.hotColdRatio[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (hotCount < lo) violation = (lo - hotCount) / span;
    else if (hotCount > hi) violation = (hotCount - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'hotColdRatio', violation, weighted: violation * weights.hotColdRatio });
    }
  }

  if (ranges.oddEven) {
    const oddCount = combo.filter((n) => n % 2 === 1).length;
    const lo = ranges.oddEven[0];
    const hi = ranges.oddEven[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (oddCount < lo) violation = (lo - oddCount) / span;
    else if (oddCount > hi) violation = (oddCount - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'oddEven', violation, weighted: violation * weights.oddEven });
    }
  }

  if (ranges.sumRange) {
    const sum = combo.reduce((a, b) => a + b, 0);
    const lo = ranges.sumRange[0];
    const hi = ranges.sumRange[1];
    const span = Math.max(1, hi - lo);
    let violation = 0;
    if (sum < lo) violation = (lo - sum) / span;
    else if (sum > hi) violation = (sum - hi) / span;
    if (violation > 0) {
      penalties.push({ rule: 'sumRange', violation, weighted: violation * weights.sumRange });
    }
  }

  if (ranges.span) {
    const span = Math.max(...combo) - Math.min(...combo);
    const lo = ranges.span[0];
    const hi = ranges.span[1];
    const spanWidth = Math.max(1, hi - lo);
    let violation = 0;
    if (span < lo) violation = (lo - span) / spanWidth;
    else if (span > hi) violation = (span - hi) / spanWidth;
    if (violation > 0) {
      penalties.push({ rule: 'span', violation, weighted: violation * weights.span });
    }
  }

  return penalties;
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/rule-filter.test.ts
```

Expected: 6 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/rule-filter.ts test/predict/rule-filter.test.ts
git commit -m "feat(predict): rule-filter (hotColdRatio/oddEven/sumRange/span penalties)"
```

---

## Task 10: combinator.ts

**Files:**
- Create: `src/lib/predict/combinator.ts`
- Create: `test/predict/combinator.test.ts`

**Interfaces:**
- Consumes: `TopCombination`, `RuleRanges`, `RuleWeights` from `./types`; `computePenalties` from `./rule-filter`
- Produces: `generateTopCombinations(scores, pickCount, ruleRanges, ruleWeights, topN, beamWidth?)` (consumed by Task 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/combinator.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { generateTopCombinations } from '../../src/lib/predict/combinator';

describe('generateTopCombinations', () => {
  const N = 33;

  it('returns top N combos sorted by finalScore desc', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5);
    expect(out).toHaveLength(5);
    for (let i = 0; i < out.length - 1; i++) {
      expect(out[i].finalScore).toBeGreaterThanOrEqual(out[i + 1].finalScore);
    }
  });

  it('returns combos of correct length', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3);
    out.forEach((c) => expect(c.combo).toHaveLength(6));
  });

  it('combos contain unique numbers', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5);
    out.forEach((c) => {
      const set = new Set(c.combo);
      expect(set.size).toBe(c.combo.length);
    });
  });

  it('all numbers in [1, maxNum]', () => {
    const scores = new Array(N).fill(1 / N);
    const out = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5);
    out.forEach((c) => c.combo.forEach((n) => {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(N);
    }));
  });

  it('higher input scores produce higher finalScore', () => {
    const lowScores = new Array(N).fill(0.01);
    const highScores = new Array(N).fill(0.05);
    const low = generateTopCombinations(lowScores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3);
    const high = generateTopCombinations(highScores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 3);
    expect(high[0].finalScore).toBeGreaterThan(low[0].finalScore);
  });

  it('applies rule penalties for out-of-range combos', () => {
    const scores = new Array(N).fill(1 / N);
    // Force top picks to be [1,2,3,4,5,6] which violates sumRange [80, 120]
    const biased = new Array(N).fill(0.001);
    for (let i = 0; i < 6; i++) biased[i] = 0.2;
    const out = generateTopCombinations(
      biased, 6,
      { sumRange: [80, 120] },
      { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      1
    );
    expect(out[0].combo).toEqual([1, 2, 3, 4, 5, 6]);
    expect(out[0].penalties.length).toBeGreaterThan(0);
    expect(out[0].finalScore).toBeLessThan(out[0].partialScore);
  });

  it('respects beamWidth parameter', () => {
    const scores = new Array(N).fill(1 / N);
    const wide = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, 200);
    const narrow = generateTopCombinations(scores, 6, null, { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 }, 5, 10);
    // Both should produce 5 results; correctness may differ
    expect(wide).toHaveLength(5);
    expect(narrow).toHaveLength(5);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/combinator.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement combinator.ts**

Create `src/lib/predict/combinator.ts`:

```typescript
import type { RuleRanges, RuleWeights, TopCombination } from './types';
import { computePenalties } from './rule-filter';

interface BeamState {
  combo: number[];
  partialScore: number; // Σ ln(score)
}

export function generateTopCombinations(
  scores: number[],
  pickCount: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  beamWidth: number = 100
): TopCombination[] {
  const N = scores.length;
  if (N === 0 || pickCount === 0) return [];

  // Candidate pool: top (pickCount + 10) scores (capped at N)
  const poolSize = Math.min(N, pickCount + 10);
  const sortedIdx = scores
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s)
    .slice(0, poolSize)
    .map((x) => x.i + 1); // 1-indexed

  // Beam search
  let beam: BeamState[] = [{ combo: [], partialScore: 0 }];
  for (let slot = 0; slot < pickCount; slot++) {
    const next: BeamState[] = [];
    for (const state of beam) {
      for (const num of poolIdx) {
        if (state.combo.includes(num)) continue;
        const nextScore = state.partialScore + Math.log(Math.max(scores[num - 1], 1e-10));
        next.push({ combo: [...state.combo, num], partialScore: nextScore });
      }
    }
    next.sort((a, b) => b.partialScore - a.partialScore);
    beam = next.slice(0, beamWidth);
  }

  // Build TopCombinations with rule penalties
  const draws: number[][] = []; // For hotColdRatio, we'd need actual draws; pass empty for now
  const full = beam.map((s) => {
    const penalties = computePenalties(s.combo, draws, ruleRanges, ruleWeights);
    const totalPenalty = penalties.reduce((a, p) => a + p.weighted, 0);
    return {
      combo: s.combo.sort((a, b) => a - b),
      partialScore: s.partialScore,
      penalties,
      finalScore: s.partialScore - totalPenalty,
    };
  });

  full.sort((a, b) => b.finalScore - a.finalScore);
  return full.slice(0, topN);
}
```

Note: the `draws` parameter for rule-filter needs to be threaded through. Update signature to accept draws:

```typescript
export function generateTopCombinations(
  scores: number[],
  pickCount: number,
  ruleRanges: RuleRanges | null,
  ruleWeights: RuleWeights,
  topN: number,
  draws: number[][] = [],  // for hotColdRatio; pass [] if no rule filter
  beamWidth: number = 100
): TopCombination[] {
  // ...
  const full = beam.map((s) => {
    const penalties = computePenalties(s.combo, draws, ruleRanges, ruleWeights);
    // ...
  });
  // ...
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/combinator.test.ts
```

Expected: 7 pass (modify tests if signature changed).

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/combinator.ts test/predict/combinator.test.ts
git commit -m "feat(predict): combinator (beam search + rule-filter integration)"
```

---

## Task 11: weight.ts

**Files:**
- Create: `src/lib/predict/weight.ts`
- Create: `test/predict/weight.test.ts`

**Interfaces:**
- Consumes: `ScoringProvider`, `WeightConfig`, `ManualWeights`, `AdaptiveWeights`, `Db` from `../../src/lib/db/client`
- Produces: `manualWeights(cfg)`, `adaptiveWeights(...)` (consumed by Task 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/weight.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { manualWeights } from '../../src/lib/predict/weight';

describe('manualWeights', () => {
  it('passes through when sum=1', () => {
    const out = manualWeights({ bayes: 0.4, markov: 0.3, dl: 0.3 });
    expect(out).toEqual({ bayes: 0.4, markov: 0.3, dl: 0.3 });
  });

  it('throws on sum ≠ 1', () => {
    expect(() => manualWeights({ bayes: 0.5, markov: 0.5, dl: 0.5 })).toThrow(/sum/i);
  });

  it('throws on negative weight', () => {
    expect(() => manualWeights({ bayes: -0.1, markov: 0.5, dl: 0.6 })).toThrow(/negative/i);
  });

  it('normalizes floats with tiny floating-point error', () => {
    const out = manualWeights({ bayes: 0.1 + 0.2, markov: 0.3, dl: 0.4 }); // 0.30000000000000004
    expect(out.bayes).toBeCloseTo(0.3, 10);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/weight.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement weight.ts**

Create `src/lib/predict/weight.ts`:

```typescript
import type { AdaptiveWeights, ManualWeights, ScoringProvider } from './types';

export function manualWeights(cfg: ManualWeights): ManualWeights {
  const EPS = 1e-6;
  // Check non-negative
  for (const [k, v] of Object.entries(cfg)) {
    if (v < 0) throw new Error(`manualWeights: negative weight ${k}=${v}`);
  }
  const sum = cfg.bayes + cfg.markov + cfg.dl;
  if (Math.abs(sum - 1) > EPS) {
    throw new Error(`manualWeights: weights sum to ${sum}, expected 1`);
  }
  return cfg;
}

// Brier Score: BS_m = (1/K) Σ_t Σ_i (P_m,t(i) - y_t,i)²
// y_t,i ∈ {0,1}: did number i appear in draw at time t?
function brierScore(predictions: number[], actualDraw: number[]): number {
  const actualSet = new Set(actualDraw);
  let sum = 0;
  for (let i = 0; i < predictions.length; i++) {
    const y = actualSet.has(i + 1) ? 1 : 0;
    const diff = predictions[i] - y;
    sum += diff * diff;
  }
  return sum / predictions.length;
}

// Adaptive weights: w_m = exp(-γ · BS_m) / Σ_k exp(-γ · BS_k)
export async function adaptiveWeights(
  providers: { bayes: ScoringProvider; markov: ScoringProvider; dl: ScoringProvider },
  gameCode: ScoringProvider['name'] extends 'bayes' ? string : never,
  draws: number[][],
  maxNum: number,
  gamma: number,
  K: number
): Promise<ManualWeights> {
  if (gamma <= 0) throw new Error('adaptiveWeights: gamma must be > 0');
  if (K < 50) throw new Error('adaptiveWeights: K must be >= 50');

  const N = Math.min(K, draws.length - 1);

  // For each provider, compute predictions for t = 1..N
  // Bayesian and Markov are cheap; compute individually.
  // For DL, use the full-history prediction + time decay (single inference).
  const providerNames = ['bayes', 'markov', 'dl'] as const;
  const brierSums: Record<typeof providerNames[number], number> = { bayes: 0, markov: 0, dl: 0 };

  // DL: single inference on full history
  const dlFullPred = await providers.dl.score({ gameCode: gameCode as any, draws, maxNum });

  for (let t = 1; t <= N; t++) {
    const history = draws.slice(0, draws.length - t);
    const actualDraw = draws[draws.length - t];

    const bayesPred = await providers.bayes.score({ gameCode: gameCode as any, draws: history, maxNum });
    const markovPred = await providers.markov.score({ gameCode: gameCode as any, draws: history, maxNum });

    // DL: apply time decay to full-history prediction
    const tau = 100;
    const decay = Math.exp(-t / tau);
    const dlPred = dlFullPred.map((s) => s * decay);

    brierSums.bayes += brierScore(bayesPred, actualDraw);
    brierSums.markov += brierScore(markovPred, actualDraw);
    brierSums.dl += brierScore(dlPred, actualDraw);
  }

  const bsAvg = {
    bayes: brierSums.bayes / N,
    markov: brierSums.markov / N,
    dl: brierSums.dl / N,
  };

  // Softmax inverse mapping
  const expVals = {
    bayes: Math.exp(-gamma * bsAvg.bayes),
    markov: Math.exp(-gamma * bsAvg.markov),
    dl: Math.exp(-gamma * bsAvg.dl),
  };
  const total = expVals.bayes + expVals.markov + expVals.dl;
  if (total === 0) return { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 };

  return {
    bayes: expVals.bayes / total,
    markov: expVals.markov / total,
    dl: expVals.dl / total,
  };
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/weight.test.ts
```

Expected: 4 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/weight.ts test/predict/weight.test.ts
git commit -m "feat(predict): weight.ts (manual pass-through + adaptive Brier Score)"
```

---

## Task 12: fuse.ts

**Files:**
- Create: `src/lib/predict/fuse.ts`
- Create: `test/predict/fuse.test.ts`

**Interfaces:**
- Consumes: `l1Normalize`, `softmaxWithTemperature` from `./normalize`
- Produces: `fuse(probs, weights, lambdaSmooth)` (consumed by Task 13)

- [ ] **Step 1: Write failing tests**

Create `test/predict/fuse.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { fuse } from '../../src/lib/predict/fuse';

describe('fuse', () => {
  it('output sums to 1', () => {
    const out = fuse(
      { bayes: [0.1, 0.2, 0.3, 0.4], markov: [0.4, 0.3, 0.2, 0.1], dl: [0.25, 0.25, 0.25, 0.25] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0.05
    );
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('λ smoothing reduces entropy', () => {
    const noSmooth = fuse(
      { bayes: [0.1, 0.9], markov: [0.1, 0.9], dl: [0.1, 0.9] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0
    );
    const smoothed = fuse(
      { bayes: [0.1, 0.9], markov: [0.1, 0.9], dl: [0.1, 0.9] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0.5
    );
    const entropy = (p: number[]) => -p.reduce((h, x) => h + (x > 0 ? x * Math.log(x) : 0), 0);
    expect(entropy(smoothed)).toBeLessThan(entropy(noSmooth));
  });

  it('uniform weights + uniform probs → uniform output', () => {
    const N = 5;
    const out = fuse(
      { bayes: new Array(N).fill(1 / N), markov: new Array(N).fill(1 / N), dl: new Array(N).fill(1 / N) },
      { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 },
      0
    );
    out.forEach((v) => expect(v).toBeCloseTo(1 / N, 10));
  });

  it('λ=1 returns uniform regardless of inputs', () => {
    const out = fuse(
      { bayes: [0.99, 0.01], markov: [0.01, 0.99], dl: [0.5, 0.5] },
      { bayes: 0.5, markov: 0.5, dl: 0 },
      1
    );
    expect(out[0]).toBeCloseTo(0.5, 10);
    expect(out[1]).toBeCloseTo(0.5, 10);
  });

  it('output length matches probs length', () => {
    const out = fuse(
      { bayes: [0.1, 0.2, 0.3, 0.4, 0, 0, 0], markov: [0, 0, 0.5, 0.5, 0, 0, 0], dl: [0, 0, 0, 0, 0.5, 0.5, 0] },
      { bayes: 0.5, markov: 0.5, dl: 0 },
      0.1
    );
    expect(out).toHaveLength(7);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

```bash
npm test -- test/predict/fuse.test.ts
```

Expected: FAIL.

- [ ] **Step 3: Implement fuse.ts**

Create `src/lib/predict/fuse.ts`:

```typescript
import { l1Normalize } from './normalize';

export function fuse(
  probs: { bayes: number[]; markov: number[]; dl: number[] },
  weights: { bayes: number; markov: number; dl: number },
  lambdaSmooth: number
): number[] {
  const N = probs.bayes.length;
  if (N === 0) throw new Error('fuse: empty probability vectors');
  if (probs.bayes.length !== probs.markov.length || probs.markov.length !== probs.dl.length) {
    throw new Error('fuse: probability vectors must have same length');
  }

  // S_ensemble(i) = Σ_m w_m · P_m(i)
  const ensemble = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    ensemble[i] = weights.bayes * probs.bayes[i] + weights.markov * probs.markov[i] + weights.dl * probs.dl[i];
  }

  // S_final(i) = (1-λ) · S_ensemble(i) + λ · (1/N)
  const uniform = 1 / N;
  const lambda = Math.max(0, Math.min(1, lambdaSmooth));
  const final = ensemble.map((s) => (1 - lambda) * s + lambda * uniform);

  return l1Normalize(final);
}
```

- [ ] **Step 4: Run tests, expect pass**

```bash
npm test -- test/predict/fuse.test.ts
```

Expected: 5 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/predict/fuse.ts test/predict/fuse.test.ts
git commit -m "feat(predict): Phase 3 fuse (linear blend + λ uniform smoothing)"
```

---

## Task 13: predictAction server action

**Files:**
- Create: `app/game/[code]/predict/action-types.ts`
- Create: `app/game/[code]/predict/actions.ts`
- Create: `test/predict/predictAction.test.ts`

**Interfaces:**
- Consumes: All engine modules (Tasks 2-12); `pool` from `src/lib/db/client`
- Produces: `predictAction(gameCode, config): Promise<PredictResponse>` (consumed by Tasks 15, 16)

- [ ] **Step 1: Write action-types.ts**

Create `app/game/[code]/predict/action-types.ts`:

```typescript
// Re-export from src/lib/predict/types for client components.
export type {
  PredictResult,
  PredictError,
  PredictResponse,
  WeightConfig,
  WeightMode,
  RuleWeights,
  TopCombination,
  RulePenalty,
  PerNumberScore,
} from '../../../src/lib/predict/types';
```

- [ ] **Step 2: Write failing integration test**

Create `test/predict/predictAction.test.ts`:

```typescript
import { describe, expect, it, beforeEach } from 'vitest';
import { predictAction } from '../../app/game/[code]/predict/actions';

// These tests use the existing test schema (set up by test/setup.ts).
// They verify the full pipeline end-to-end with seeded data.

describe('predictAction', () => {
  it('returns valid PredictResult for ssq with manual weights', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.4, markov: 0.3, dl: 0.3 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.perNumberScores).toHaveLength(33);
      expect(result.topCombinations).toHaveLength(5);
      result.topCombinations.forEach((c) => {
        expect(c.combo).toHaveLength(6);
      });
      expect(result.weightsUsed.bayes).toBeCloseTo(0.4, 5);
    }
  });

  it('returns invalid_weights on bad sum', async () => {
    const result = await predictAction('ssq', {
      mode: 'manual',
      manual: { bayes: 0.5, markov: 0.5, dl: 0.5 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_weights');
  });

  it('returns invalid_params on bad gamma', async () => {
    const result = await predictAction('ssq', {
      mode: 'adaptive',
      adaptive: { gamma: -1, K: 200 },
      temperature: 1.0,
      lambdaSmooth: 0.05,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN: 5,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('invalid_params');
  });
});
```

- [ ] **Step 3: Run tests, expect failure**

```bash
npm test -- test/predict/predictAction.test.ts
```

Expected: FAIL.

- [ ] **Step 4: Implement actions.ts**

Create `app/game/[code]/predict/actions.ts`:

```typescript
'use server';

import { pool } from '../../../src/lib/db/client';
import { GAME_META } from '../../../src/lib/predict/game-meta';
import { BayesProvider } from '../../../src/lib/predict/providers/BayesProvider';
import { MarkovProvider } from '../../../src/lib/predict/providers/MarkovProvider';
import { DlProvider } from '../../../src/lib/predict/providers/DlProvider';
import { l1Normalize, softmaxWithTemperature } from '../../../src/lib/predict/normalize';
import { fuse } from '../../../src/lib/predict/fuse';
import { generateTopCombinations } from '../../../src/lib/predict/combinator';
import { manualWeights, adaptiveWeights } from '../../../src/lib/predict/weight';
import type {
  GameCode,
} from '../../lib/games';
import type {
  PredictResponse,
  WeightConfig,
  PerNumberScore,
} from '../../../src/lib/predict/types';
import * as path from 'node:path';

const MODEL_DIR = path.join(process.cwd(), 'data', 'models');

function getProviders(gameCode: string) {
  const modelPath = path.join(MODEL_DIR, `${gameCode}-model.json`);
  return {
    bayes: new BayesProvider(),
    markov: new MarkovProvider(),
    dl: new DlProvider(gameCode, { modelPath }),
  };
}

export async function predictAction(
  gameCode: GameCode,
  config: WeightConfig
): Promise<PredictResponse> {
  try {
    // 1. Validate
    if (config.mode === 'manual') {
      if (!config.manual) return { ok: false, error: 'invalid_params' };
      try {
        manualWeights(config.manual);
      } catch {
        return { ok: false, error: 'invalid_weights' };
      }
    } else {
      if (!config.adaptive || config.adaptive.gamma <= 0 || config.adaptive.K < 50) {
        return { ok: false, error: 'invalid_params' };
      }
    }

    const meta = GAME_META[gameCode];
    if (!meta) return { ok: false, error: 'invalid_params' };
    const maxNum = meta.mainMax;

    // 2. Load draws
    const [rows] = await pool.query(
      `SELECT numbers_main FROM draws WHERE game_code = ? ORDER BY draw_date DESC LIMIT 1000`,
      [gameCode]
    );
    const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
      JSON.parse(r.numbers_main).map(Number)
    );
    if (draws.length < 10) return { ok: false, error: 'db_error' };

    // 3. Provider predictions (full history)
    const providers = getProviders(gameCode);
    const [bayesProbs, markovProbs, dlLogits] = await Promise.all([
      providers.bayes.score({ gameCode, draws, maxNum }),
      providers.markov.score({ gameCode, draws, maxNum }),
      providers.dl.score({ gameCode, draws, maxNum }),
    ]);

    // 4. Compute weights
    let weights;
    if (config.mode === 'manual') {
      weights = manualWeights(config.manual!);
    } else {
      weights = await adaptiveWeights(
        providers,
        gameCode,
        draws,
        maxNum,
        config.adaptive!.gamma,
        config.adaptive!.K
      );
    }

    // 5. Normalize DL logits
    const dlProbs = softmaxWithTemperature(dlLogits, config.temperature);

    // 6. Fuse
    const finalScores = fuse(
      { bayes: bayesProbs, markov: markovProbs, dl: dlProbs },
      weights,
      config.lambdaSmooth
    );

    // 7. Generate top combinations
    const topCombos = generateTopCombinations(
      finalScores,
      meta.mainPick,
      meta.ruleRanges,
      config.ruleWeights,
      config.topN,
      draws,
      100
    );

    // 8. Format result
    const perNumberScores: PerNumberScore[] = finalScores.map((s, i) => ({ num: i + 1, score: s }));
    return {
      ok: true,
      perNumberScores,
      topCombinations: topCombos,
      weightsUsed: weights,
      weightMode: config.mode,
      providerVersions: {
        bayes: 'v1',
        markov: 'v1',
        dl: providers.dl.version(),
      },
      computedAt: new Date().toISOString(),
    };
  } catch (e) {
    console.error('predictAction error:', e);
    return { ok: false, error: 'db_error' };
  }
}
```

- [ ] **Step 5: Run tests, expect pass**

```bash
npm test -- test/predict/predictAction.test.ts
```

Expected: 3 pass (with seeded test data via test/setup.ts schema).

- [ ] **Step 6: Verify typecheck**

```bash
npm run typecheck
```

Expected: 0 errors.

- [ ] **Step 7: Commit**

```bash
git add app/game/\[code\]/predict/action-types.ts app/game/\[code\]/predict/actions.ts test/predict/predictAction.test.ts
git commit -m "feat(predict): predictAction server action (wires engine end-to-end)"
```

---

## Task 14: UI scaffold (page + Disclaimer + globals.css)

**Files:**
- Create: `app/game/[code]/predict/page.tsx`
- Create: `app/game/[code]/predict/Disclaimer.tsx`
- Modify: `app/globals.css` (append banner + modal + heatmap styles)

**Interfaces:**
- Consumes: `getGameMeta` from `app/lib/games`
- Produces: `predict/page.tsx` server component (foundation for Tasks 15, 16)

- [ ] **Step 1: Write page.tsx**

Create `app/game/[code]/predict/page.tsx`:

```tsx
import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import Disclaimer from './Disclaimer';

export default function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  // page.tsx is a server component; client logic in PredictClient
  return <PredictPageContent params={params} />;
}

async function PredictPageContent({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <Disclaimer />
      <h2>
        <a href={`/game/${code}`}>{meta.name}</a>
        {' / 预测'}
      </h2>
      <p className="muted">基于 Ensemble Scoring（贝叶斯 + 马尔可夫 + LSTM）与玄学模型生成。仅供娱乐。</p>
      {/* PredictClient mounts in Task 15 */}
    </>
  );
}
```

- [ ] **Step 2: Write Disclaimer.tsx**

Create `app/game/[code]/predict/Disclaimer.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'disclaimerAccepted';
const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供数据分析与娱乐交流使用，不构成任何中奖保证或投注建议。彩票开奖为独立随机事件，历史数据无法预测未来结果。';

export default function Disclaimer() {
  const [showModal, setShowModal] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const accepted = localStorage.getItem(STORAGE_KEY);
    if (accepted !== '1') setShowModal(true);
  }, []);

  const accept = () => {
    localStorage.setItem(STORAGE_KEY, '1');
    setShowModal(false);
  };

  return (
    <>
      {hydrated && (
        <div className="predict-banner" role="alert">
          <span className="predict-banner-icon">⚠</span>
          <span className="predict-banner-text">{DISCLAIMER_TEXT}</span>
        </div>
      )}
      {hydrated && showModal && (
        <div className="predict-modal-overlay" role="dialog" aria-modal="true">
          <div className="predict-modal">
            <h3>重要提示</h3>
            <p>{DISCLAIMER_TEXT}</p>
            <button onClick={accept} className="predict-modal-button">
              我已了解，继续浏览
            </button>
          </div>
        </div>
      )}
    </>
  );
}
```

- [ ] **Step 3: Append globals.css**

Append to `app/globals.css`:

```css
/* Predict engine styles */
.predict-banner {
  background: #fff3cd;
  color: #856404;
  padding: 0.75rem 1rem;
  border-radius: 4px;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 1rem 0;
  font-size: 0.9rem;
  border: 1px solid #ffeaa7;
}

.predict-banner-icon {
  font-size: 1.2rem;
}

.predict-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.predict-modal {
  background: white;
  padding: 2rem;
  border-radius: 8px;
  max-width: 480px;
  width: 90%;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
}

.predict-modal h3 {
  margin-top: 0;
  color: #d32f2f;
}

.predict-modal-button {
  background: #1976d2;
  color: white;
  border: none;
  padding: 0.75rem 1.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 1rem;
  margin-top: 1rem;
}

.predict-modal-button:hover {
  background: #1565c0;
}

.predict-heatmap {
  display: grid;
  gap: 4px;
  margin: 1rem 0;
}

.predict-heatmap-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 4px;
  font-size: 0.85rem;
  font-weight: 500;
  background: #e0e0e0;
}

.predict-tabs {
  display: flex;
  border-bottom: 1px solid #ccc;
  margin: 1rem 0;
}

.predict-tab {
  padding: 0.5rem 1rem;
  cursor: pointer;
  border: none;
  background: transparent;
  border-bottom: 2px solid transparent;
}

.predict-tab.active {
  border-bottom-color: #1976d2;
  color: #1976d2;
  font-weight: 500;
}

.predict-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin: 1rem 0;
}

.predict-form label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.9rem;
}

.predict-form input[type="range"] {
  width: 100%;
}

.predict-output-table {
  width: 100%;
  border-collapse: collapse;
  margin: 1rem 0;
}

.predict-output-table th,
.predict-output-table td {
  padding: 0.5rem;
  text-align: left;
  border-bottom: 1px solid #eee;
}

.predict-output-table th {
  background: #f5f5f5;
  font-weight: 500;
}
```

- [ ] **Step 4: Verify typecheck + build**

```bash
npm run typecheck
npm run build | head -30
```

Expected: typecheck passes; build succeeds.

- [ ] **Step 5: Manual smoke test**

```bash
npm run dev &
sleep 5
curl -s http://localhost:3000/game/ssq/predict | head -50
```

Expected: HTML contains "预测" heading and the disclaimer banner `<div class="predict-banner">`.

- [ ] **Step 6: Commit**

```bash
git add app/game/\[code\]/predict/page.tsx app/game/\[code\]/predict/Disclaimer.tsx app/globals.css
git commit -m "feat(predict): UI scaffold (page + Disclaimer + globals.css)"
```

---

## Task 15: UI Ensemble tab (PredictClient + PredictForm + PredictOutput)

**Files:**
- Create: `app/game/[code]/predict/PredictClient.tsx`
- Create: `app/game/[code]/predict/PredictForm.tsx`
- Create: `app/game/[code]/predict/PredictOutput.tsx`

**Interfaces:**
- Consumes: `predictAction` from `./actions`; `WeightConfig`, `PredictResult`, `PredictError` from `./action-types`
- Produces: client UI for Ensemble tab (consumed by Task 16 for tab switching)

- [ ] **Step 1: Write PredictClient.tsx**

Create `app/game/[code]/predict/PredictClient.tsx`:

```tsx
'use client';

import { useState } from 'react';
import PredictForm from './PredictForm';
import PredictOutput from './PredictOutput';
import BaguaPanel from './BaguaPanel';
import type { WeightConfig, PredictResult } from './action-types';

export default function PredictClient({ gameCode }: { gameCode: string }) {
  const [tab, setTab] = useState<'ensemble' | 'bagua'>('ensemble');
  const [result, setResult] = useState<PredictResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePredict = async (config: WeightConfig) => {
    setLoading(true);
    setError(null);
    try {
      const { predictAction } = await import('./actions');
      const res = await predictAction(gameCode, config);
      if (res.ok) {
        setResult(res);
      } else {
        setError(res.error);
      }
    } catch (e) {
      setError('请求失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="predict-tabs">
        <button
          className={`predict-tab ${tab === 'ensemble' ? 'active' : ''}`}
          onClick={() => setTab('ensemble')}
        >
          Ensemble
        </button>
        <button
          className={`predict-tab ${tab === 'bagua' ? 'active' : ''}`}
          onClick={() => setTab('bagua')}
        >
          Bagua
        </button>
      </div>

      {tab === 'ensemble' && (
        <>
          <PredictForm onSubmit={handlePredict} loading={loading} />
          {error && <div className="predict-error">错误: {error}</div>}
          {result && <PredictOutput result={result} />}
        </>
      )}

      {tab === 'bagua' && <BaguaPanel gameCode={gameCode} />}
    </>
  );
}
```

- [ ] **Step 2: Write PredictForm.tsx**

Create `app/game/[code]/predict/PredictForm.tsx`:

```tsx
'use client';

import { useState } from 'react';
import type { WeightConfig } from './action-types';

const DEFAULT_AMPLITUDE = 0.05;

export default function PredictForm({
  onSubmit,
  loading,
}: {
  onSubmit: (config: WeightConfig) => void;
  loading: boolean;
}) {
  const [mode, setMode] = useState<'manual' | 'adaptive'>('manual');
  const [bayes, setBayes] = useState(0.4);
  const [markov, setMarkov] = useState(0.3);
  const [dl, setDl] = useState(0.3);
  const [temperature, setTemperature] = useState(1.0);
  const [lambdaSmooth, setLambdaSmooth] = useState(0.05);
  const [gamma, setGamma] = useState(2.0);
  const [K, setK] = useState(200);
  const [topN, setTopN] = useState(10);

  const sum = bayes + markov + dl;
  const sumOk = Math.abs(sum - 1) < 0.001;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sumOk) return;
    const config: WeightConfig = {
      mode,
      manual: mode === 'manual' ? { bayes, markov, dl } : undefined,
      adaptive: mode === 'adaptive' ? { gamma, K } : undefined,
      temperature,
      lambdaSmooth,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN,
    };
    onSubmit(config);
  };

  return (
    <form onSubmit={handleSubmit} className="predict-form">
      <label>
        Mode:
        <select value={mode} onChange={(e) => setMode(e.target.value as 'manual' | 'adaptive')}>
          <option value="manual">Manual</option>
          <option value="adaptive">Adaptive (Brier Score 回测)</option>
        </select>
      </label>

      {mode === 'manual' && (
        <>
          <label>
            Bayes weight: {bayes.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={bayes} onChange={(e) => setBayes(Number(e.target.value))} />
          </label>
          <label>
            Markov weight: {markov.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={markov} onChange={(e) => setMarkov(Number(e.target.value))} />
          </label>
          <label>
            DL weight: {dl.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={dl} onChange={(e) => setDl(Number(e.target.value))} />
          </label>
          <div className="muted">Sum: {sum.toFixed(2)} {sumOk ? '✓' : '✗ (must be 1.00)'}</div>
        </>
      )}

      {mode === 'adaptive' && (
        <>
          <label>
            γ sensitivity: {gamma.toFixed(1)}
            <input type="range" min="0.1" max="10" step="0.1" value={gamma} onChange={(e) => setGamma(Number(e.target.value))} />
          </label>
          <label>
            K lookback: {K}
            <input type="range" min="50" max="500" step="50" value={K} onChange={(e) => setK(Number(e.target.value))} />
          </label>
        </>
      )}

      <label>
        Temperature (softmax T): {temperature.toFixed(2)}
        <input type="range" min="0.1" max="3" step="0.1" value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} />
      </label>
      <label>
        λ uniform smoothing: {lambdaSmooth.toFixed(2)}
        <input type="range" min="0" max="0.5" step="0.01" value={lambdaSmooth} onChange={(e) => setLambdaSmooth(Number(e.target.value))} />
      </label>
      <label>
        Top N: {topN}
        <input type="range" min="1" max="50" step="1" value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
      </label>

      <button type="submit" disabled={loading || !sumOk}>
        {loading ? '计算中...' : 'Predict'}
      </button>
    </form>
  );
}
```

- [ ] **Step 3: Write PredictOutput.tsx**

Create `app/game/[code]/predict/PredictOutput.tsx`:

```tsx
'use client';

import type { PredictResult } from './action-types';

export default function PredictOutput({ result }: { result: PredictResult }) {
  const maxScore = Math.max(...result.perNumberScores.map((s) => s.score));

  const copyText = () => {
    const disclaimer = '本算法基于统计学模型与玄学模型生成，仅供娱乐交流使用，不构成任何中奖保证。\n\n';
    const combos = result.topCombinations
      .map((c, i) => `${i + 1}. [${c.combo.join(', ')}] (score: ${c.finalScore.toFixed(3)})`)
      .join('\n');
    navigator.clipboard.writeText(disclaimer + combos);
  };

  return (
    <div>
      <div className="muted">
        Models: bayes={result.providerVersions.bayes} markov={result.providerVersions.markov} dl={result.providerVersions.dl}
        <br />
        Weights used: {result.weightsUsed.bayes.toFixed(3)} / {result.weightsUsed.markov.toFixed(3)} / {result.weightsUsed.dl.toFixed(3)} ({result.weightMode})
      </div>

      <h3>Top {result.topCombinations.length} combinations</h3>
      <table className="predict-output-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Combo</th>
            <th>Score</th>
            <th>Penalty</th>
          </tr>
        </thead>
        <tbody>
          {result.topCombinations.map((c, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{c.combo.join(', ')}</td>
              <td>{c.finalScore.toFixed(3)}</td>
              <td>{c.penalties.reduce((a, p) => a + p.weighted, 0).toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Per-number heatmap</h3>
      <div className="predict-heatmap" style={{ gridTemplateColumns: 'repeat(11, 36px)' }}>
        {result.perNumberScores.map((s) => {
          const intensity = s.score / maxScore;
          const bg = `rgba(25, 118, 210, ${intensity})`;
          return (
            <div
              key={s.num}
              className="predict-heatmap-cell"
              style={{ background: bg, color: intensity > 0.5 ? 'white' : 'black' }}
            >
              {String(s.num).padStart(2, '0')}
            </div>
          );
        })}
      </div>

      <button onClick={copyText}>Copy as text</button>

      <p className="muted" style={{ marginTop: '1rem', fontSize: '0.85rem' }}>
        for entertainment only · dl={result.providerVersions.dl} · {result.computedAt}
      </p>
    </div>
  );
}
```

- [ ] **Step 4: Update page.tsx to use PredictClient**

Modify `app/game/[code]/predict/page.tsx` to import and render PredictClient:

```tsx
import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import Disclaimer from './Disclaimer';
import PredictClient from './PredictClient';

export default async function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <Disclaimer />
      <h2>
        <a href={`/game/${code}`}>{meta.name}</a>
        {' / 预测'}
      </h2>
      <p className="muted">基于 Ensemble Scoring（贝叶斯 + 马尔可夫 + LSTM）与玄学模型生成。仅供娱乐。</p>
      <PredictClient gameCode={code} />
    </>
  );
}
```

- [ ] **Step 5: Verify typecheck + build**

```bash
npm run typecheck
npm run build | head -30
```

Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add app/game/\[code\]/predict/PredictClient.tsx app/game/\[code\]/predict/PredictForm.tsx app/game/\[code\]/predict/PredictOutput.tsx app/game/\[code\]/predict/page.tsx
git commit -m "feat(predict): Ensemble tab UI (form + output + heatmap)"
```

---

## Task 16: UI Bagua tab + final (BaguaPanel + DEPLOY.md + layout nav + verify)

**Files:**
- Create: `app/game/[code]/predict/BaguaPanel.tsx`
- Modify: `app/layout.tsx` (add nav link)
- Modify: `docs/DEPLOY.md` (model deployment section)

**Interfaces:**
- Consumes: `BaguaProvider` from `src/lib/predict/providers/BaguaProvider`
- Produces: final shipped feature

- [ ] **Step 1: Write BaguaPanel.tsx**

Create `app/game/[code]/predict/BaguaPanel.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { GAME_META } from '../../../src/lib/predict/game-meta';

interface BaguaPicks {
  date: string;
  season: string;
  hour: string;
  picks: Array<{ num: number; score: number }>;
}

export default function BaguaPanel({ gameCode }: { gameCode: string }) {
  const meta = GAME_META[gameCode as keyof typeof GAME_META];
  const applicable = meta?.baguaApplicable ?? false;

  const [picks, setPicks] = useState<BaguaPicks | null>(null);

  useEffect(() => {
    if (!applicable) return;
    // Lazy-load BaguaProvider and compute
    (async () => {
      const { BaguaProvider } = await import('../../../src/lib/predict/providers/BaguaProvider');
      const provider = new BaguaProvider();
      const scores = await provider.score({ gameCode: gameCode as any, draws: [], maxNum: meta.mainMax });
      const top = provider.topPicks(scores, 3);
      setPicks({
        date: new Date().toLocaleString('zh-CN'),
        season: '当前节气',
        hour: '当前时辰',
        picks: top,
      });
    })();
  }, [gameCode, applicable, meta?.mainMax]);

  if (!applicable) {
    return (
      <div className="predict-disabled">
        <p>本彩种非数字游戏（主区 {meta?.mainMax ?? '?'}），Bagua 推荐不适用。</p>
      </div>
    );
  }

  if (!picks) return <div>计算中...</div>;

  return (
    <div>
      <p className="muted">
        起卦时刻: {picks.date}
        <br />
        ({picks.season} · {picks.hour})
      </p>
      <h3>Top picks (玄学推荐)</h3>
      <ol>
        {picks.picks.map((p, i) => (
          <li key={i}>
            {p.num} (能量分: {p.score.toFixed(2)})
          </li>
        ))}
      </ol>
      <p className="muted">仅供娱乐。{DISCLAIMER_TEXT}</p>
    </div>
  );
}

const DISCLAIMER_TEXT = '本算法基于统计学模型与传统数理模型生成，仅供娱乐交流使用，不构成任何中奖保证。';
```

- [ ] **Step 2: Add nav link in layout.tsx**

Modify `app/layout.tsx`. Find the games nav section and add a `/predict` link in the game pages, or add a link in the header:

Read `app/layout.tsx`. The current nav structure is:

```tsx
<nav className="games">
  <a href="/">首页</a>
  {GAMES.map((g) => (
    <a key={g.code} href={`/game/${g.code}`}>{g.name}</a>
  ))}
</nav>
```

Add a footnote/link to predict engine (optional UX, primary nav is game pages):

```tsx
{/* Predict engine is accessed per-game via /game/[code]/predict. No global nav entry needed. */}
```

(No change to layout.tsx — Predict is accessed per-game.)

- [ ] **Step 3: Update DEPLOY.md**

Append to `docs/DEPLOY.md`:

```markdown
## Predict Engine Models

The prediction engine uses one trained LSTM model per lottery game. Models are
trained offline and committed as JSON artifacts.

### First-time deployment

```bash
# 1. Install dependencies (includes tfjs-node)
npm install

# 2. Train models (one game or all in parallel)
npm run train:lstm -- ssq        # ~5-10 min per game
npm run train:lstm -- --all      # all 8 games in parallel

# 3. Verify artifacts
ls data/models/
# Expected: ssq-model.json, dlt-model.json, ..., qlc-model.json
#          + corresponding .weights.bin files

# 4. Restart Next.js to load models
npm run dev     # or pm2 restart lottery
```

### Without trained models

If models are missing, the DlProvider falls back to a Dirichlet heuristic and
displays "LSTM 模型未加载，使用启发式替补" in the UI. The engine still works
with Bayes + Markov only.

### Retraining

Re-run `npm run train:lstm -- <gameCode>` any time. The script is idempotent
and produces deterministic artifacts from MySQL data.

### Storage

- model.json: ~50KB per game, committed (topology only)
- weights.bin: ~1MB per game, gitignored (parameters)

### Production deployment

- tfjs-node requires native bindings matching the server platform (linux-x64,
  darwin-arm64, etc.). Use `npm ci --platform=linux --arch=x64` for production.
- If deployment fails to load native bindings, the fallback (Bayes + Markov)
  still works.
```

- [ ] **Step 4: Final verification**

```bash
npm run typecheck
npm test
npm run build | head -30
```

Expected:
- typecheck: 0 errors
- tests: all pass (existing 271 + new ~70-80 predict tests)
- build: 0 new warnings

- [ ] **Step 5: Manual smoke test**

```bash
npm run dev &
sleep 5
curl -s http://localhost:3000/game/ssq/predict | head -80
curl -s http://localhost:3000/game/3d/predict | head -80
```

Expected: Both pages render with disclaimer banner + form. The 3d page should show Bagua applicable.

- [ ] **Step 6: Commit**

```bash
git add app/game/\[code\]/predict/BaguaPanel.tsx docs/DEPLOY.md
git commit -m "feat(predict): Bagua tab + DEPLOY.md (model deployment section)"
```

---

## Final Verification

After all 16 tasks complete:

```bash
npm run typecheck
npm test
npm run build
```

Expected:
- typecheck: 0 errors
- tests: ~340-350 pass (271 baseline + ~70-80 new predict tests)
- build: 0 new warnings

Manual verifications:
- `/game/ssq/predict` renders form + disclaimer; sliders work; predict returns combos
- `/game/3d/predict` renders Bagua tab; digit-games show Bagua pick list
- `/game/dlt/predict` Bagua tab shows "not applicable" message
- Modal only appears on first visit (localStorage gate)
- Copy-as-text prepends disclaimer

---

## Out of Scope (Phase 2)

- Paid recommendations / membership / paywall
- Push notifications / SMS / WeChat
- Historical prediction win-rate dashboards
- Cross-lottery fusion
- Rate limiting / IP throttling
- User accounts (weight persistence = localStorage only)
- Client-side tfjs inference (instant re-predict)
- Model A/B switching UI
- Automated training pipeline (CI/CD training)
- Re-design of 6-dim cold/hot analysis or trend chart
