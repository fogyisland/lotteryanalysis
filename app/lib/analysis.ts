import 'server-only';
import { cache } from 'react';
import type { Pool } from 'mysql2/promise';
import { pool } from '../../src/lib/db/client';
import { getSpecialLabel, type SpecialRange } from './games';

/**
 * 6-dimension analysis aggregation layer.
 *
 * Six sub-domains — frequency / omission / structure / zones / trends / tails —
 * each consume the same recent-draw snapshot (≤1000 rows) and produce pure
 * data shapes for Task B's UI. All work happens in JS over the snapshot so
 * 1000 draws × 33 numbers (ssq) finishes in <10 ms; 1000 draws × 20 numbers
 * (kl8) is comparable. The cap of 1000 prevents full-history scans from
 * blowing up request latency for games with 20+ years of data.
 *
 * Why one snapshot, six derivations:
 *   - Single SQL query is cheap (indexed by (game_code, draw_date DESC)).
 *   - Each derivation can re-use `recentDrawsForAnalysis` without re-fetching.
 *   - `React.cache` memoizes the snapshot within a single request so multiple
 *     tabs (when Task B renders them in parallel) share one DB round trip.
 *
 * Number storage invariant: `numbers_main` is JSON like `["01","02",...]` with
 * two-digit zero-padded strings — see src/lib/db/upsert.ts. We compare via
 * `Number()` after stripping the pad, since the `padStart(2,'0')` is purely
 * a display convention and analytics work in integer space.
 */
const SNAPSHOT_LIMIT = 1000;

/** Number, draw_date, main/special arrays — the basic row for any analysis. */
export interface AnalysisDraw {
  issue: string;
  draw_date: string;
  main: number[];
  special: number[];
}

/** 单个号码在 5 个窗口内的开出次数。 */
export interface FrequencyWindow {
  w10: number;
  w30: number;
  w50: number;
  w100: number;
  total: number;
}

export interface FrequencyNumberRow {
  number: number;
  windows: FrequencyWindow;
}

/** 最近一期/上一期的号码快照（主号 + 特别号，均按原位排列）。 */
export interface FrequencyDrawSnapshot {
  issue: string;
  draw_date: string;
  main: number[];
  special: number[];
}

/** Frequency dimension: count per number over 4 windows + last-draw repeats. */
export interface FrequencyData {
  numbers: FrequencyNumberRow[];
  /**
   * 特别号码（双色球蓝球 / 大乐透后区 / 七乐彩特别号 / 七星彩末位）频次。
   * 无特别号的彩种为 null —— UI 据此决定是否渲染蓝球区块。
   */
  specialNumbers: FrequencyNumberRow[] | null;
  /** 特别号码范围，与 specialNumbers 同增减。 */
  specialRange: { min: number; max: number } | null;
  /** 特别号码的称呼（蓝球 / 后区 / 特别号），无特别号时为 null。 */
  specialLabel: string | null;
  lastDraw: FrequencyDrawSnapshot;
  prevDraw: FrequencyDrawSnapshot;
  repeats: number[];
  /** 最近两期特别号码的重合号码（通常 0 或 1 个）。 */
  specialRepeats: number[];
}

/** Omission dimension: per-number current / max / avg run of misses. */
export interface OmissionData {
  numbers: Array<{
    number: number;
    currentOmission: number;
    maxOmission: number;
    avgOmission: number;
    expectationIndex: number;
  }>;
  totalDraws: number;
}

/** Structure dimension: per-draw 4-way classification (odd/even/big/small + prime + mod3). */
export interface StructureData {
  points: Array<{
    issue: string;
    draw_date: string;
    oddCount: number;
    evenCount: number;
    bigCount: number;
    smallCount: number;
    primeCount: number;
    compositeCount: number;
    mod0: number;
    mod1: number;
    mod2: number;
  }>;
  /** For UI legend: midpoint where big/small split happens (rounded up). */
  midpoint: number;
}

/** Zones dimension: thirds + sum + span per draw. */
export interface ZonesData {
  points: Array<{
    issue: string;
    draw_date: string;
    zone1: number;
    zone2: number;
    zone3: number;
    sum: number;
    span: number;
  }>;
  /** Per-game thirds — ceil(mainMax / 3). */
  zoneRanges: { z1: [number, number]; z2: [number, number]; z3: [number, number] };
}

/** Trends dimension: cold-to-hot transitions + std dev of frequency per draw. */
export interface TrendsData {
  recentColds: Array<{ number: number; missedFor: number; appearedNext: number[] }>;
  stdDevHistory: Array<{ drawDate: string; stdDev: number }>;
}

/** Tails dimension: per-tail digit 0-9 statistics. */
export interface TailsData {
  tails: Array<{
    tail: number;
    count30: number;
    count100: number;
    totalCount: number;
    currentOmission: number;
  }>;
}

export interface AnalysisResult {
  gameCode: string;
  /** 主号码闭区间下界（数字型彩种为 0）。 */
  mainMin: number;
  /** 主号码闭区间上界。 */
  mainMax: number;
  totalDraws: number;
  frequency: FrequencyData;
  omission: OmissionData;
  structure: StructureData;
  zones: ZonesData;
  trends: TrendsData;
  tails: TailsData;
}

/**
 * Single DB round trip per request. Memoized via `React.cache` so multiple
 * components on the same page (the 6 tabs) share one snapshot.
 *
 * `dbPool` is parameterized for tests — production callers omit it and
 * resolve to the singleton `pool`. Tests pass the test pool directly so
 * `mock-client.ts`'s vi.mock on `src/lib/db/client` is bypassed for these
 * tests (we never touch `tx()`).
 */
async function loadDraws(
  gameCode: string,
  limit: number,
  dbPool: Pool = pool,
): Promise<AnalysisDraw[]> {
  // ORDER BY draw_date DESC — draws[0] is the most recent. mainCount is not
  // known here so we keep ALL numbers in each draw's `main` array; downstream
  // derivations handle per-game sizing (mainMax, mainCount, midpoint, thirds).
  const [rows] = await dbPool.query(
    `SELECT issue, draw_date, numbers_main, numbers_special
     FROM draws
     WHERE game_code = ?
     ORDER BY draw_date DESC, issue DESC
     LIMIT ?`,
    [gameCode, limit],
  );
  return (rows as Array<{ issue: string; draw_date: string; numbers_main: string; numbers_special: string }>)
    .map((r) => ({
      issue: r.issue,
      draw_date: r.draw_date,
      main: (JSON.parse(r.numbers_main) as string[]).map((n) => Number(n)),
      special: (JSON.parse(r.numbers_special) as string[]).map((n) => Number(n)),
    }));
}

/**
 * Per-request memoization. Each call within one React render tree shares
 * one DB query. Different (gameCode, limit) tuples are cached independently.
 */
const getDrawsCached = cache(
  async (gameCode: string, limit: number): Promise<AnalysisDraw[]> =>
    loadDraws(gameCode, limit),
);

/**
 * Top-level aggregation. Reads ≤1000 most recent draws and produces all 6
 * dimensions in one pass. Cache is keyed by `gameCode` so calling twice
 * for the same game is free; calling for a different game fetches again.
 *
 * `getAnalysisData` itself uses `cache` so the same gameCode within a
 * request never re-runs the aggregations, even if multiple tabs mount.
 *
 * `mainMin` / `mainMax` 是主号码闭区间，来自彩票目录（src/lib/lottery/catalog.ts）。
 * 数字型彩种（3D/排列3/排列5/七星彩）必须传 mainMin = 0，否则 0 号会被漏掉。
 */
export const getAnalysisData = cache(
  async (
    gameCode: string,
    mainMin: number,
    mainMax: number,
    specialMin?: number,
    specialMax?: number,
  ): Promise<AnalysisResult> => {
    const draws = await getDrawsCached(gameCode, SNAPSHOT_LIMIT);
    const specialRange =
      specialMin !== undefined && specialMax !== undefined && specialMax >= specialMin
        ? { min: specialMin, max: specialMax }
        : null;
    return computeAll(gameCode, mainMin, mainMax, draws, specialRange);
  },
);

/**
 * Pure aggregation over a pre-loaded snapshot. Exposed (not just internal)
 * so tests can call it with fixture arrays without going through the DB —
 * keeps unit tests fast and DB-independent.
 *
 * `specialRange` 为空表示该彩种没有特别号码（3D/快乐8/排列3/排列5），
 * 此时 frequency.specialNumbers 为 null。
 */
export function computeAll(
  gameCode: string,
  mainMin: number,
  mainMax: number,
  draws: AnalysisDraw[],
  specialRange: SpecialRange | null = null,
): AnalysisResult {
  const frequency = computeFrequency(mainMin, mainMax, draws, specialRange);
  frequency.specialLabel = specialRange ? getSpecialLabel(gameCode) : null;
  return {
    gameCode,
    mainMin,
    mainMax,
    totalDraws: draws.length,
    frequency,
    omission: computeOmission(mainMin, mainMax, draws),
    structure: computeStructure(mainMin, mainMax, draws),
    zones: computeZones(mainMin, mainMax, draws),
    trends: computeTrends(mainMin, mainMax, draws),
    tails: computeTails(draws),
  };
}

/**
 * 统计某一组号码在 w10/w30/w50/w100/total 五个窗口内的开出次数。
 * `valuesOf` 决定取主号码还是特别号码；窗口按 draws 的下标（DESC 顺序）。
 */
function countWindows(
  draws: AnalysisDraw[],
  valuesOf: (draw: AnalysisDraw) => number[],
  min: number,
  max: number,
): FrequencyNumberRow[] {
  const rows = new Map<number, FrequencyWindow>();
  for (let n = min; n <= max; n++) {
    rows.set(n, { w10: 0, w30: 0, w50: 0, w100: 0, total: 0 });
  }
  for (let i = 0; i < draws.length; i++) {
    const d = draws[i]!;
    for (const value of valuesOf(d)) {
      if (!Number.isInteger(value) || value < min || value > max) continue;
      const windows = rows.get(value)!;
      windows.total++;
      if (i < 10) windows.w10++;
      if (i < 30) windows.w30++;
      if (i < 50) windows.w50++;
      if (i < 100) windows.w100++;
    }
  }
  return [...rows.entries()].map(([number, windows]) => ({ number, windows }));
}

/** Frequency per number over w10/w30/w50/w100/total windows + last-draw repeats. */
function computeFrequency(
  mainMin: number,
  mainMax: number,
  draws: AnalysisDraw[],
  specialRange: SpecialRange | null,
): FrequencyData {
  const numbers = countWindows(draws, (d) => d.main, mainMin, mainMax);
  const specialNumbers = specialRange
    ? countWindows(draws, (d) => d.special, specialRange.min, specialRange.max)
    : null;

  // Last 2 draws + intersection (repeats).
  // draws[0] is the most recent (DESC order); [1] is the previous.
  const lastDraw = draws[0];
  const prevDraw = draws[1];
  let repeats: number[] = [];
  if (lastDraw && prevDraw) {
    const prevSet = new Set(prevDraw.main);
    repeats = [...new Set(lastDraw.main.filter((m) => prevSet.has(m)))].sort((a, b) => a - b);
  }
  let specialRepeats: number[] = [];
  if (lastDraw && prevDraw && specialRange) {
    const prevSpecialSet = new Set(prevDraw.special);
    specialRepeats = [...new Set(lastDraw.special.filter((m) => prevSpecialSet.has(m)))]
      .sort((a, b) => a - b);
  }
  return {
    numbers,
    specialNumbers,
    specialRange,
    specialLabel: null,
    lastDraw: lastDraw
      ? {
        issue: lastDraw.issue,
        draw_date: lastDraw.draw_date,
        main: [...lastDraw.main],
        special: [...lastDraw.special],
      }
      : { issue: '', draw_date: '', main: [], special: [] },
    prevDraw: prevDraw
      ? {
        issue: prevDraw.issue,
        draw_date: prevDraw.draw_date,
        main: [...prevDraw.main],
        special: [...prevDraw.special],
      }
      : { issue: '', draw_date: '', main: [], special: [] },
    repeats,
    specialRepeats,
  };
}

/**
 * Per-number omission. Draws are DESC-ordered, so walking forward in the
 * array is moving "back in time". `currentOmission` is the index of the
 * first row containing this number (0 means it appeared in the most recent
 * draw). `maxOmission` is the longest stretch without it.
 *
 * avgOmission = totalDraws / count (or totalDraws if count=0 — number has
 * never appeared; rendered as "∞" by the UI). expectationIndex =
 * currentOmission / avgOmission; >1 means it's overdue.
 */
function computeOmission(mainMin: number, mainMax: number, draws: AnalysisDraw[]): OmissionData {
  const totalDraws = draws.length;
  const numbers = [];
  for (let m = mainMin; m <= mainMax; m++) {
    let currentOmission = totalDraws;
    let maxOmission = 0;
    let count = 0;
    let runStart = -1;
    for (let i = 0; i < totalDraws; i++) {
      const hit = draws[i]!.main.includes(m);
      if (hit) {
        count++;
        if (currentOmission === totalDraws) currentOmission = i;
        if (runStart >= 0) {
          // Close a run of misses
          const run = i - runStart;
          if (run > maxOmission) maxOmission = run;
          runStart = -1;
        }
      } else if (runStart < 0) {
        runStart = i;
      }
    }
    // Trailing run (number hasn't appeared since runStart).
    if (runStart >= 0) {
      const run = totalDraws - runStart;
      if (run > maxOmission) maxOmission = run;
    }
    const avgOmission = count > 0 ? totalDraws / count : totalDraws;
    const expectationIndex = count > 0 ? currentOmission / avgOmission : 0;
    numbers.push({
      number: m,
      currentOmission,
      maxOmission,
      avgOmission,
      expectationIndex,
    });
  }
  return { numbers, totalDraws };
}

/**
 * Per-draw 4-way classification.
 *   - big/small: split at midpoint = 区间正中（向上取整）
 *   - prime/composite: prime list hardcoded below for ≤100 (all current games)
 *   - mod 3: number % 3 for the 012-路 classification common in Chinese
 *     lottery analysis (路 = remainder class)
 *
 * Numbers ≤1 are neither prime nor composite (1 is a unit); we count them
 * as composite for the chart since they don't fit the prime category.
 */
const PRIMES = new Set([
  2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47,
  53, 59, 61, 67, 71, 73, 79, 83, 89, 97,
]);

function computeStructure(mainMin: number, mainMax: number, draws: AnalysisDraw[]): StructureData {
  // 大小分界点 = 区间正中（向上取整）：双色球 1–33 → 17；3D 0–9 → 4。
  const midpoint = mainMin + Math.ceil((mainMax - mainMin + 1) / 2) - 1;
  const points = draws.map((d) => {
    let oddCount = 0,
      evenCount = 0,
      bigCount = 0,
      smallCount = 0,
      primeCount = 0,
      compositeCount = 0,
      mod0 = 0,
      mod1 = 0,
      mod2 = 0;
    for (const m of d.main) {
      if (m % 2 === 0) evenCount++;
      else oddCount++;
      if (m > midpoint) bigCount++;
      else smallCount++;
      if (m >= 2 && PRIMES.has(m)) primeCount++;
      else compositeCount++;
      const r = m % 3;
      if (r === 0) mod0++;
      else if (r === 1) mod1++;
      else mod2++;
    }
    return {
      issue: d.issue,
      draw_date: d.draw_date,
      oddCount,
      evenCount,
      bigCount,
      smallCount,
      primeCount,
      compositeCount,
      mod0,
      mod1,
      mod2,
    };
  });
  return { points, midpoint };
}

/**
 * Zone thirds: 按号码区间三等分。Sum/span are simple aggregates per draw.
 *
 * 区间长度不能被 3 整除时（例如 33、35）用上取整的三等分，保证每个号码
 * 恰好落进一个区间：
 *   z1 = [min, min+ceil(size/3)-1]
 *   z2 = [z1 末位+1, min+2*ceil(size/3)-1]
 *   z3 = [z2 末位+1, max]
 * 双色球 1–33 → [1,11] [12,22] [23,33]；3D 0–9 → [0,3] [4,7] [8,9]。
 */
function computeZones(mainMin: number, mainMax: number, draws: AnalysisDraw[]): ZonesData {
  const size = mainMax - mainMin + 1;
  const third = Math.ceil(size / 3);
  const z1End = mainMin + third - 1;
  const z2End = mainMin + third * 2 - 1;
  const zoneRanges = {
    z1: [mainMin, z1End] as [number, number],
    z2: [z1End + 1, z2End] as [number, number],
    z3: [z2End + 1, mainMax] as [number, number],
  };
  const points = draws.map((d) => {
    let zone1 = 0,
      zone2 = 0,
      zone3 = 0,
      sum = 0,
      min = Infinity,
      max = -Infinity;
    for (const m of d.main) {
      sum += m;
      if (m < min) min = m;
      if (m > max) max = m;
      if (m <= z1End) zone1++;
      else if (m <= z2End) zone2++;
      else zone3++;
    }
    const span = min === Infinity ? 0 : max - min;
    return {
      issue: d.issue,
      draw_date: d.draw_date,
      zone1,
      zone2,
      zone3,
      sum,
      span,
    };
  });
  return { points, zoneRanges };
}

/**
 * Cold-to-hot: numbers with `currentOmission > avgOmission` (overdue) and
 * how often they appeared in the next 5 draws after their omission peak.
 *
 * Simplified: for each number, find the draw index where its longest
 * omission ended (maxOmission's first hit). Look at draws i+1..i+5 — record
 * appearances. We only emit rows for numbers that DID have such a peak,
 * capped at 12 to keep the panel compact.
 *
 * stdDevHistory: per-draw std dev of main-number frequencies counted over
 * the prior 30 draws (a "smoothness" metric — higher means uneven distribution).
 */
function computeTrends(mainMin: number, mainMax: number, draws: AnalysisDraw[]): TrendsData {
  const totalDraws = draws.length;
  // recentColds: walk omission per number, find max-omission point
  const recentColds: Array<{ number: number; missedFor: number; appearedNext: number[] }> = [];
  for (let m = mainMin; m <= mainMax; m++) {
    let maxRun = 0;
    let maxRunStart = -1;
    let runStart = -1;
    for (let i = 0; i < totalDraws; i++) {
      const hit = draws[i]!.main.includes(m);
      if (hit) {
        if (runStart >= 0) {
          const run = i - runStart;
          if (run > maxRun) {
            maxRun = run;
            maxRunStart = runStart;
          }
          runStart = -1;
        }
      } else if (runStart < 0) {
        runStart = i;
      }
    }
    // We only care about runs that *ended* — so a maxRunStart of -1 (number
    // is currently in its longest run) doesn't get a "appearedNext" tail.
    if (maxRunStart < 0 || maxRun < 3) continue;
    const endIdx = maxRunStart + maxRun;
    const appearedNext: number[] = [];
    for (let j = endIdx + 1; j <= Math.min(endIdx + 5, totalDraws - 1); j++) {
      if (draws[j]!.main.includes(m)) appearedNext.push(totalDraws - 1 - j);
    }
    recentColds.push({ number: m, missedFor: maxRun, appearedNext });
    if (recentColds.length >= 12) break;
  }

  // stdDevHistory: sliding window of 30 draws
  const size = mainMax - mainMin + 1;
  const stdDevHistory: Array<{ drawDate: string; stdDev: number }> = [];
  for (let i = 0; i < totalDraws; i++) {
    const start = i;
    const end = Math.min(i + 30, totalDraws);
    // counts[k] 对应号码 mainMin + k
    const counts = new Array<number>(size).fill(0);
    for (let j = start; j < end; j++) {
      for (const m of draws[j]!.main) {
        if (m >= mainMin && m <= mainMax) counts[m - mainMin]!++;
      }
    }
    const window = end - start;
    const total = counts.reduce((s, c) => s + c, 0);
    const mean = window > 0 ? total / size / window : 0;
    let variance = 0;
    for (let k = 0; k < size; k++) {
      const rate = window > 0 ? counts[k]! / window : 0;
      variance += (rate - mean) * (rate - mean);
    }
    variance /= size;
    stdDevHistory.push({ drawDate: draws[i]!.draw_date, stdDev: Math.sqrt(variance) });
  }
  return { recentColds, stdDevHistory };
}

/**
 * Tail = last digit (m % 10). Aggregates counts over 30/100/total windows
 * plus current omission. Useful for pl3/pl5 (each ball is one digit) and as
 * a secondary view for ssq/dlt (which work on the last digit of each ball).
 */
function computeTails(draws: AnalysisDraw[]): TailsData {
  const totalCount = new Array<number>(10).fill(0);
  const count30 = new Array<number>(10).fill(0);
  const count100 = new Array<number>(10).fill(0);
  const currentOmission = new Array<number>(10).fill(draws.length);
  const n = draws.length;
  for (let i = 0; i < n; i++) {
    const seen = new Set<number>();
    for (const m of draws[i]!.main) {
      const t = m % 10;
      seen.add(t);
      totalCount[t]!++;
      if (i < 30) count30[t]!++;
      if (i < 100) count100[t]!++;
    }
    for (const t of seen) {
      if (currentOmission[t] === n) currentOmission[t]! = i;
    }
  }
  const tails = [];
  for (let t = 0; t < 10; t++) {
    tails.push({
      tail: t,
      count30: count30[t]!,
      count100: count100[t]!,
      totalCount: totalCount[t]!,
      currentOmission: currentOmission[t]!,
    });
  }
  return { tails };
}