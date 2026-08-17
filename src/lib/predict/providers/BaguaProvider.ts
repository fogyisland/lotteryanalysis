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
    // Only digit games: 3d/pl3/pl5/qxc (maxNum=10); non-digit (ssq/dlt) has maxNum > 10
    if (maxNum > 10) {
      throw new Error(`Bagua not applicable for game ${gameCode} (maxNum ${maxNum} > 10)`);
    }

    const scores = new Array(9).fill(0);
    const season = SEASON_OF_MONTH(date.getMonth());
    const hour = HOUR_OF(date);

    // Base: each number has weight 1
    for (let i = 0; i < 9; i++) scores[i] = 1;

    // Season boost
    const sb = SEASON_BOOST[season];
    for (let i = 1; i <= 9; i++) {
      if (sb[i]) scores[i - 1]! += sb[i]! * 0.5;
    }

    // Hour boost: figures whose element matches hour get +0.3
    const hourEls = HOUR_ELEMENTS[hour]!;
    for (let i = 1; i <= 9; i++) {
      if (hourEls.includes(ELEMENT_OF[i - 1]!)) scores[i - 1]! += 0.3;
    }

    // L1 normalize to make sum = 1 (Bagua is a recommendation signal,
    // but caller expects sum ≤ 1; downstream softmax may re-normalize)
    const total = scores.reduce((a, b) => a + b, 0);
    if (total === 0) return scores.map(() => 1 / 9);
    return scores.map((s) => s / total);
  }

  topPicks(scores: number[], n: number): Array<{ num: number; score: number }> {
    return scores
      .map((s, i) => ({ num: i + 1, score: s }))
      .sort((a, b) => b.score - a.score)
      .slice(0, n);
  }
}
