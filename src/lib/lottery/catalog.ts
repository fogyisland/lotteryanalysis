// src/lib/lottery/catalog.ts
//
// 彩票彩种目录 —— 全站唯一权威的「彩票域」静态数据来源。
//
// 为什么集中到一处：
//   此前彩种元数据分散在两份定义里，而且 mainMax 的语义不一致——
//     · app/lib/games.ts        mainMax = 号码个数（3D 记 10，七星彩记 14）
//     · src/lib/predict/game-meta.ts  mainMax = 号码上界（3D 记 9，七星彩记 9）
//   七星彩在两处分别写成 14 和 9，直接导致号码分析页把 10–14 当成主号统计、
//   同时漏掉真实存在的 0。本目录统一用「闭区间 [mainMin, mainMax]」表达号码范围，
//   其余模块（GAMES / GAME_META / 数据库种子）全部从这里派生。
//
// 目录里放的是「玩法规则」，不是「开奖结果」：开奖号码、奖级、中奖地区都由采集
// 写入 draws / prize_tiers / winner_regions，属于业务数据，不属于种子。

/** 彩种代码。与 draws.game_code、games.code 完全一致。 */
export type LotteryGameCode = 'ssq' | '3d' | 'qlc' | 'kl8' | 'dlt' | 'pl3' | 'pl5' | 'qxc';

/** 发行机构。 */
export type LotteryCategory = '福彩' | '体彩';

/**
 * 组合规则区间。四个维度都是可选的：彩种不适用某条规则时留空，
 * 组合评分时该维度不参与惩罚。
 *
 * 区间含义：
 *   hotColdRatio — 冷热号个数比（[最少, 最多]）
 *   oddEven      — 奇数个数（[最少, 最多]）
 *   sumRange     — 和值区间（闭区间）
 *   span         — 跨度（最大值 - 最小值）区间（闭区间）
 */
export interface RuleRanges {
  hotColdRatio?: [number, number];
  oddEven?: [number, number];
  sumRange?: [number, number];
  span?: [number, number];
}

/** 特别号规则（双色球蓝球 / 大乐透后区 / 七乐彩特别号 / 七星彩末位）。 */
export interface LotterySpecialSpec {
  /** 闭区间下界：七星彩末位可以是 0，其余彩种从 1 开始。 */
  min: number;
  /** 闭区间上界。 */
  max: number;
  /** 每期特别号个数。 */
  count: number;
  /** 界面称呼。 */
  label: string;
}

/**
 * 开奖时间表。
 *
 * 存在的意义是区分「源返回空」的两种原因：
 *   · 还没到开奖时间 → 正常（今天还没开）
 *   · 已经过了开奖时间 → 异常（数据源出问题）
 * 没有它，采集任务只能把空响应一律当成失败，夜里跑「抓今天」必然误报。
 */
export interface LotteryDrawSchedule {
  /** 开奖时间（北京时间 HH:mm）。 */
  drawTime: string;
  /** 每周开奖的星期（0=周日，1=周一 … 6=周六）；null = 每天开奖。 */
  drawDays: number[] | null;
}

/** 一个彩种的完整定义。 */
export interface LotteryGameDefinition {
  code: LotteryGameCode;
  name: string;
  category: LotteryCategory;
  /** 主号个数（不含特别号）。 */
  mainCount: number;
  /** 主号闭区间下界。数字型彩种（3D/排列3/排列5/七星彩）为 0。 */
  mainMin: number;
  /** 主号闭区间上界。 */
  mainMax: number;
  /** 特别号规则；无特别号的彩种为 null。 */
  special: LotterySpecialSpec | null;
  /** 采集数据源标识，按采集顺序（先到先覆盖）。 */
  sources: string[];
  /** 组合规则区间；无规则约束的彩种为 null（快乐8）。 */
  ruleRanges: RuleRanges | null;
  /** 八卦推荐是否适用：仅 0–9 的数字型彩种能把号码映射到洛书九宫。 */
  baguaApplicable: boolean;
  /**
   * 允许的「一注几个号」（快乐8 的选一…选十）。
   *
   * 与 `mainCount` 的区别：`mainCount` 是**开奖**的号码个数（快乐8 每期开 20 个），
   * `pickOptions` 是**投注**时一注的号码个数（快乐8 只有 1–10 个）。
   * 两者混用会生成买不到的票 —— 现场就出现过：快乐8 预测给出「选 20 个号」。
   *
   * 缺省 = 一注就是 mainCount 个号（双色球 6、大乐透 5、七乐彩 7…）。
   */
  pickOptions?: number[];
  /** 默认玩法（一注几个号）；缺省 = pickOptions 的最大值。 */
  defaultPick?: number;
  /** 开奖时间表：用来判断「今天这一期开没开」。 */
  drawSchedule: LotteryDrawSchedule;
  /**
   * 主号是否允许重复（数字型彩种为 true）。
   *
   * 组选玩法下同一注里可以出现相同数字 —— 3D 的「1 1 2」是合法的组选3 型，
   * 排列5 的「1 1 2 3 4」同理。所以数字型彩种不能套用「一注内号码互异」的
   * 约束，否则会漏掉约 28%（3D）/ 70%（排列5）/ 85%（七星彩主号）的合法注。
   *
   * 非数字型彩种（双色球 / 大乐透 / 七乐彩 / 快乐8）天然互异，不设此字段。
   */
  allowRepeats?: boolean;
  /**
   * 主号是否**按位**（直选）玩法：号码按位置排列，位置有独立含义。
   *
   * 3D / 排列3 / 排列5 是三位或五位数字，七星彩主号是六位数字 —— 一等奖都要求
   * 「排列一致」。把主号当成一个无序号码袋会丢掉位置信息：模型只能学到
   * 「某个数字整体偏热」，学不到「第一位偏大、第四位偏小」。
   *
   * 开启后预测引擎按「每位一个概率分布」建模、组合按位拼接、命中按位比较；
   * 组选（不分位）只作为可选玩法保留（见 `groupPlay`）。
   */
  positional?: boolean;
  /**
   * 是否支持组选玩法（3D / 排列3 的组选3、组选6）。
   *
   * 排列5 与七星彩的一等奖只有直选，没有组选，因此不设此字段；引擎对这两种
   * 彩种会强制按位。
   */
  groupPlay?: boolean;
  /**
   * 特别号与主号是否互斥（七乐彩）。
   *
   * 七乐彩的特别号是从剩余 23 个号码里摇出来的，绝不会与 7 个主号重复。
   * 模型若允许重号，会推荐一张规则上不存在的票，关联统计也会被污染。
   */
  specialExcludesMain?: boolean;
  /**
   * 已知可信的历史数据起点（YYYY-MM-DD）。缺省表示全历史都可信。
   *
   * 存在的唯一理由是**大乐透**：2014-01-01 之前的公开历史数据（上游来源，
   * 2007-05-30 ~ 2013-12-31 共 1014 期）主号分布系统性偏离均匀分布 ——
   * 实测 χ²/df ≈ 7.6、p ≈ 1e-22、最大偏离 5.5σ（29–35 号整体偏高，
   * 4 / 15 / 16 号偏低）；2014-01-01 之后的 1945 期 χ²/df = 0.986，
   * 与均匀分布一致。对照组：其余 7 个彩种全历史逐年检验都没有触发显著偏离。
   *
   * 因此**统计检验、频次分析、模型训练都从这个日期起算** ——
   * 否则会把「历史数据口径问题」当成「开奖机制问题」，
   * 也会让模型去拟合一段已知有偏的数据。
   */
  trustedHistoryFrom?: string;
}

/**
 * 8 个彩种的完整定义。
 *
 * 数据源说明（与 src/lib/sources/registry.ts 一一对应，test/lottery/catalog.test.ts
 * 会断言两者不漂移）：
 *   zhcw     — 中彩网，福彩 2003+ 全量历史，但不带中奖地区
 *   cwl      — 中国福彩官网，2013+ 且带中奖地区
 *   sporttery— 中国体彩官网
 * 福彩 ssq/3d/qlc 先采 zhcw 再采 cwl（cwl 覆盖 2013+ 并带回中奖地区）；
 * 快乐8 只有 cwl；体彩四个彩种只有 sporttery。
 */
export const CATALOG: LotteryGameDefinition[] = [
  {
    code: 'ssq',
    name: '双色球',
    category: '福彩',
    mainCount: 6,
    mainMin: 1,
    mainMax: 33,
    special: { min: 1, max: 16, count: 1, label: '蓝球' },
    sources: ['zhcw', 'cwl'],
    ruleRanges: {
      hotColdRatio: [2, 4],
      oddEven: [2, 4],
      sumRange: [80, 120],
      span: [18, 28],
    },
    baguaApplicable: false,
    drawSchedule: { drawTime: '21:15', drawDays: [2, 4, 0] },
  },
  {
    code: '3d',
    name: '福彩3D',
    category: '福彩',
    mainCount: 3,
    mainMin: 0,
    mainMax: 9,
    special: null,
    sources: ['zhcw', 'cwl'],
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
    allowRepeats: true,
    positional: true,
    groupPlay: true,
    drawSchedule: { drawTime: '21:15', drawDays: null },
  },
  {
    code: 'qlc',
    name: '七乐彩',
    category: '福彩',
    mainCount: 7,
    mainMin: 1,
    mainMax: 30,
    special: { min: 1, max: 30, count: 1, label: '特别号' },
    sources: ['zhcw', 'cwl'],
    ruleRanges: { sumRange: [50, 130], span: [15, 28] },
    baguaApplicable: false,
    specialExcludesMain: true,
    drawSchedule: { drawTime: '21:15', drawDays: [1, 3, 5] },
  },
  {
    code: 'kl8',
    name: '快乐8',
    category: '福彩',
    mainCount: 20,
    mainMin: 1,
    mainMax: 80,
    special: null,
    sources: ['cwl'],
    ruleRanges: null,
    baguaApplicable: false,
    drawSchedule: { drawTime: '21:30', drawDays: null },
    // 快乐8 每期开 20 个号（mainCount=20 是**开奖**口径），
    // 但**投注**时每注只能选 1–10 个号码（选一…选十，选十中十 500 万）。
    //
    // 之前直接把 mainCount=20 当成一注的号码个数 → 预测给出「选 20 个号」的票，
    // 这在规则上是**买不到的**（没有「选二十」这个玩法），复式更离谱。
    // 所以这里单独给出「一注几个号」的玩法选项，预测按玩法生成注。
    pickOptions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    defaultPick: 10,
  },
  {
    code: 'dlt',
    name: '超级大乐透',
    category: '体彩',
    mainCount: 5,
    mainMin: 1,
    mainMax: 35,
    special: { min: 1, max: 12, count: 2, label: '后区' },
    sources: ['sporttery'],
    ruleRanges: {
      hotColdRatio: [1, 4],
      oddEven: [1, 4],
      sumRange: [60, 110],
      span: [15, 30],
    },
    baguaApplicable: false,
    drawSchedule: { drawTime: '21:25', drawDays: [1, 3, 6] },
    // 2014-01-01 之前的公开历史数据主号分布系统性偏离均匀分布（见字段注释）。
    trustedHistoryFrom: '2014-01-01',
  },
  {
    code: 'pl3',
    name: '排列3',
    category: '体彩',
    mainCount: 3,
    mainMin: 0,
    mainMax: 9,
    special: null,
    sources: ['sporttery'],
    ruleRanges: { sumRange: [0, 27], span: [0, 9] },
    baguaApplicable: true,
    allowRepeats: true,
    positional: true,
    groupPlay: true,
    drawSchedule: { drawTime: '21:25', drawDays: null },
  },
  {
    code: 'pl5',
    name: '排列5',
    category: '体彩',
    mainCount: 5,
    mainMin: 0,
    mainMax: 9,
    special: null,
    sources: ['sporttery'],
    ruleRanges: { sumRange: [0, 45], span: [0, 9] },
    baguaApplicable: true,
    allowRepeats: true,
    positional: true,
    drawSchedule: { drawTime: '21:25', drawDays: null },
  },
  {
    code: 'qxc',
    name: '七星彩',
    category: '体彩',
    mainCount: 6,
    mainMin: 0,
    mainMax: 9,
    special: { min: 0, max: 14, count: 1, label: '特别号' },
    sources: ['sporttery'],
    ruleRanges: { sumRange: [14, 40], span: [4, 9] },
    baguaApplicable: true,
    allowRepeats: true,
    positional: true,
    drawSchedule: { drawTime: '21:25', drawDays: [2, 5, 0] },
    // 2020-10-11（第 20100 期）新七星彩改版：第 7 位由 0–9 改为 0–14；
    // 更早历史第 7 位永远不会出现 10–14，混入会导致特别号频次、随机性检验与模型训练严重失真。
    trustedHistoryFrom: '2020-10-11',
  },
];

/** 按代码取彩种定义；未知代码返回 undefined。 */
export function getGameDefinition(code: string): LotteryGameDefinition | undefined {
  return CATALOG.find((def) => def.code === code);
}

/**
 * 该彩种「已知可信」的历史数据起点（YYYY-MM-DD）；null = 全历史都可信。
 *
 * 统计检验、频次分析、模型训练都应当从这一天起算，理由见
 * `LotteryGameDefinition.trustedHistoryFrom` 的注释（大乐透 2014 年前的
 * 公开历史数据有系统性偏差）。
 */
export function getTrustedHistoryFrom(code: string): string | null {
  return getGameDefinition(code)?.trustedHistoryFrom ?? null;
}

/**
 * 主号号码个数 = 区间长度。
 *
 * 注意：这是「号码个数」，不是「号码上界」。例如 3D 的号码是 0–9，
 * 上界是 9，个数是 10；双色球是 1–33，上界与个数都是 33。
 */
export function mainNumberCount(def: LotteryGameDefinition): number {
  return def.mainMax - def.mainMin + 1;
}

/** 目录里的彩种代码列表（顺序与 CATALOG 一致）。 */
export function catalogCodes(): LotteryGameCode[] {
  return CATALOG.map((def) => def.code);
}

/**
 * 某个彩种「今天这一期」的开奖时刻（本地时区）。
 *
 * 返回 null 表示**今天不开奖**（该彩种不是每周都开）。
 * 数字型彩种（3D/排列3/排列5/快乐8）每天都开，返回当天开奖时刻。
 */
export function drawMomentOfToday(
  schedule: LotteryDrawSchedule,
  now: Date,
): Date | null {
  if (schedule.drawDays !== null && !schedule.drawDays.includes(now.getDay())) return null;
  const [hh, mm] = schedule.drawTime.split(':').map(Number);
  if (hh === undefined || mm === undefined || !Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const at = new Date(now);
  at.setHours(hh, mm, 0, 0);
  return at;
}
