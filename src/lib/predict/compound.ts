// 复式票生成：在单式组合基础上补选号码，按 C(n,k) 展开成注。
//
// 例（双色球）：基准 6+1，加一个主号、一个蓝球 → 7+2，
// 展开注数 = C(7,6) × C(2,1) = 14。大乐透基准 5+2，6+3 → C(6,5) × C(3,2) = 18。

import type {
  CompoundBet,
  CompoundConfig,
  CompoundTicket,
  PerNumberScore,
  SpecialResult,
  TopCombination,
} from './types';
import type { ScoreShape } from './shape';

/** 单张复式票最多展开多少注明细，防止 11+4 这类形态把响应撑爆。 */
export const MAX_EXPANDED_BETS = 60;

/** 最多为排名前几的组合生成复式票。 */
const MAX_COMPOUND_RANKS = 3;

/** 组合数 C(n, k)。n、k 都很小（<= 12），直接乘除即可。 */
export function binomial(n: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(k)) return 0;
  if (k < 0 || k > n) return 0;
  const kk = Math.min(k, n - k);
  let result = 1;
  for (let i = 0; i < kk; i++) {
    result = (result * (n - i)) / (i + 1);
  }
  return Math.round(result);
}

/** 从 items 中取 k 个的所有组合（顺序按输入顺序，结果确定）。 */
export function combinations<T>(items: T[], k: number): T[][] {
  if (k < 0 || k > items.length) return [];
  if (k === 0) return [[]];

  const result: T[][] = [];
  const picked: T[] = [];

  const walk = (start: number): void => {
    if (picked.length === k) {
      result.push([...picked]);
      return;
    }
    const need = k - picked.length;
    for (let i = start; i <= items.length - need; i++) {
      picked.push(items[i]!);
      walk(i + 1);
      picked.pop();
    }
  };

  walk(0);
  return result;
}

interface MainZone {
  min: number;
  max: number;
  pickCount: number;
}

function nextBestMainExtras(
  combo: number[],
  scores: number[],
  zone: MainZone,
  extra: number,
): number[] {
  const used = new Set(combo);
  return scores
    .map((score, index) => ({ value: zone.min + index, score }))
    .filter((entry) => !used.has(entry.value))
    .sort((a, b) => b.score - a.score || a.value - b.value)
    .slice(0, Math.max(0, extra))
    .map((entry) => entry.value);
}

function nextBestSpecialExtras(
  special: SpecialResult,
  extra: number,
): number[] {
  const used = new Set(special.topPicks);
  return special.perNumberScores
    .filter((entry: PerNumberScore) => !used.has(entry.num))
    .sort((a, b) => b.score - a.score || a.num - b.num)
    .slice(0, Math.max(0, extra))
    .map((entry) => entry.num);
}

function expandTicket(
  main: number[],
  special: number[],
  mainPick: number,
  specialPick: number,
): { expanded: CompoundBet[]; truncated: boolean } {
  const mainSets = combinations(main, mainPick);
  const specialSets = specialPick > 0 ? combinations(special, specialPick) : [[]];
  // 真实注数 = 主号组合数 × 特别号组合数；明细只保留前 MAX_EXPANDED_BETS 注。
  // 用总数判断是否截断，避免「恰好 60 注」被误标成只显示了前 60 注。
  const totalBets = mainSets.length * specialSets.length;

  const expanded: CompoundBet[] = [];
  for (const mainSet of mainSets) {
    for (const specialSet of specialSets) {
      if (expanded.length >= MAX_EXPANDED_BETS) break;
      expanded.push({ main: mainSet, special: specialSet });
    }
    if (expanded.length >= MAX_EXPANDED_BETS) break;
  }
  return { expanded, truncated: totalBets > MAX_EXPANDED_BETS };
}

/**
 * 为排名靠前的组合生成复式票。
 *
 * - `mainExtra` / `specialExtra` 均为 0（或缺省）时不生成任何票；
 * - 特别号分区不存在时忽略 `specialExtra`；
 * - 最多取前 3 组组合，展开明细最多 `MAX_EXPANDED_BETS` 注。
 */
export function buildCompoundTickets(
  combos: TopCombination[],
  scores: number[],
  zone: MainZone,
  special: SpecialResult | null,
  compound?: CompoundConfig,
): CompoundTicket[] {
  if (!compound || combos.length === 0) return [];

  const mainExtra = Math.max(0, Math.floor(compound.mainExtra));
  const specialExtra = special ? Math.max(0, Math.floor(compound.specialExtra)) : 0;
  if (mainExtra === 0 && specialExtra === 0) return [];

  const tickets: CompoundTicket[] = [];
  const limit = Math.min(combos.length, MAX_COMPOUND_RANKS);

  for (let i = 0; i < limit; i++) {
    const combo = combos[i]!;
    // 号码池去重：复式注数公式 C(n,k) 本身就假设号码互异。
    // 数字型彩种（组选）的基准组合可能含同号（组选3 型），此时若把重复号
    // 带进池子，展开出来的票会混着组选3 与组选6 两种玩法，注数也不再是 C(n,k)。
    const main = [...new Set([...combo.combo, ...nextBestMainExtras(combo.combo, scores, zone, mainExtra)])]
      .sort((a, b) => a - b);

    const specialPick = special?.pickCount ?? 0;
    const specialNumbers = special
      ? [...special.topPicks, ...nextBestSpecialExtras(special, specialExtra)]
        .sort((a, b) => a - b)
      : [];

    const betCount = binomial(main.length, zone.pickCount)
      * (special ? binomial(specialNumbers.length, specialPick) : 1);

    const { expanded, truncated } = expandTicket(main, specialNumbers, zone.pickCount, specialPick);

    tickets.push({
      rank: i + 1,
      main,
      special: specialNumbers,
      mainPick: zone.pickCount,
      specialPick,
      betCount,
      expanded,
      truncated,
      finalScore: combo.finalScore,
    });
  }

  return tickets;
}

/**
 * 按位直选的复式展开。
 *
 * 与袋模型「多选几个号再 C(n,k)」不同，直选的每一位是独立的：每位多选 M 个数字，
 * 展开注数 = Π M（笛卡尔积），不是组合数。
 *
 * @param extraPerPosition 每位额外加几个数字（0 = 单式）
 */
export function buildPositionalCompoundTickets(
  combos: TopCombination[],
  scores: number[],
  shape: ScoreShape,
  min: number,
  extraPerPosition: number,
  special: SpecialResult | null,
  compound?: CompoundConfig,
): CompoundTicket[] {
  if (!compound || combos.length === 0) return [];
  if (shape.positions < 2) return [];

  const extra = Math.max(0, Math.floor(extraPerPosition));
  const specialExtra = special ? Math.max(0, Math.floor(compound.specialExtra)) : 0;
  if (extra === 0 && specialExtra === 0) return [];

  const tickets: CompoundTicket[] = [];
  const limit = Math.min(combos.length, MAX_COMPOUND_RANKS);

  for (let rankIndex = 0; rankIndex < limit; rankIndex++) {
    const combo = combos[rankIndex]!;
    const sets: number[][] = [];

    for (let position = 0; position < shape.positions; position++) {
      const start = position * shape.poolSize;
      const base = combo.combo[position];
      const used = new Set<number>(base === undefined ? [] : [base]);
      const candidates = scores
        .slice(start, start + shape.poolSize)
        .map((score, index) => ({ value: min + index, score }))
        .filter((entry) => !used.has(entry.value))
        .sort((a, b) => b.score - a.score || a.value - b.value)
        .slice(0, extra)
        .map((entry) => entry.value);
      const set = [...(base === undefined ? [] : [base]), ...candidates].sort((a, b) => a - b);
      sets.push(set);
    }

    const specialPick = special?.pickCount ?? 0;
    const specialNumbers = special
      ? [...special.topPicks, ...nextBestSpecialExtras(special, specialExtra)].sort((a, b) => a - b)
      : [];

    const mainCombos = sets.reduce((product, set) => product * set.length, 1);
    const specialCombos = specialPick > 0 ? binomial(specialNumbers.length, specialPick) : 1;
    const betCount = mainCombos * specialCombos;

    // 展开明细：按位笛卡尔积，最多 MAX_EXPANDED_BETS 注。
    const expanded: CompoundBet[] = [];
    const walk = (position: number, picked: number[]): void => {
      if (expanded.length >= MAX_EXPANDED_BETS) return;
      if (position === sets.length) {
        for (const specialSet of specialPick > 0 ? combinations(specialNumbers, specialPick) : [[]]) {
          if (expanded.length >= MAX_EXPANDED_BETS) return;
          expanded.push({ main: [...picked], special: specialSet });
        }
        return;
      }
      for (const value of sets[position]!) {
        picked.push(value);
        walk(position + 1, picked);
        picked.pop();
        if (expanded.length >= MAX_EXPANDED_BETS) return;
      }
    };
    walk(0, []);

    tickets.push({
      rank: rankIndex + 1,
      main: combo.combo,
      positionSets: sets,
      special: specialNumbers,
      mainPick: shape.positions,
      specialPick,
      betCount,
      expanded,
      truncated: betCount > MAX_EXPANDED_BETS,
      finalScore: combo.finalScore,
    });
  }

  return tickets;
}

