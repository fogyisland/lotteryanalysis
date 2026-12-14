/**
 * 趋势页的纯逻辑层：区间解析、粒度换算、同比/环比计算、格式化。
 *
 * 这里刻意不导入数据库（也不导入 `server-only`），这样可以用普通单测覆盖
 * 「区间边界」「跨年同月」「缺失销售额」「对比基线」这些最容易算错、又最难
 * 靠肉眼发现的分支。真正的 SQL 聚合在 `app/lib/db.ts` 的 `queryTrendBuckets`
 * 与 `queryTrendAggregate`。
 *
 * 区间约定：
 * - UI 传进来的是 `YYYY-MM-DD`（含边界）。
 * - `snapFrom` / `snapToExclusive` 把区间对齐到粒度边界（年 → 整年，月 → 整月，
 *   期 → 原样），这样「年度」不会出现半年的残缺桶，环比/同比才有意义。
 * - SQL 用半开区间 `draw_date >= start AND draw_date < endExclusive`，
 *   字符串比较即可命中 `idx_draws_date (game_code, draw_date)`。
 */

export const TREND_GRANULARITIES = ['year', 'month', 'draw'] as const;
export type TrendGranularity = (typeof TREND_GRANULARITIES)[number];

export const TREND_PRESETS = ['all', '1y', '3y', '5y'] as const;
export type TrendPreset = (typeof TREND_PRESETS)[number];

/**
 * 「按期」粒度的数据点上限。超过后只取最近 N 期画图与列表，
 * 汇总指标仍按整个区间统计（另走聚合 SQL），并在页面上给出提示。
 */
export const MAX_DRAW_BUCKETS = 400;

export interface TrendQuery {
  granularity: TrendGranularity;
  preset: TrendPreset;
  /** YYYY-MM-DD，含边界；null 表示不限 */
  from: string | null;
  to: string | null;
}

/** SQL 聚合出的一个周期（金额单位为「分」，与 draws 表一致）。 */
export interface RawTrendBucket {
  /** 年：2024 / 月：2024-03 / 期：2024-03-15#2024023 */
  key: string;
  drawCount: number;
  salesTotalCents: number | null;
  /** 该周期内有销售额记录的期数；= drawCount 表示没有缺失 */
  salesCount: number;
  avgPoolCents: number | null;
  maxPoolCents: number | null;
  poolCount: number;
}

/** 计算完同比/环比、可直接渲染的一个周期。 */
export interface TrendBucket extends RawTrendBucket {
  /** 行内展示：2024 年 / 2024 年 3 月 / 2024-03-15 */
  label: string;
  /** 图表 X 轴用，尽量短：2024 / 24-03 / 03-15 */
  shortLabel: string;
  /** 仅「按期」粒度有值 */
  issue: string | null;
  avgSalesCents: number | null;
  /** 环比：与上一个周期相比（年→上一年，月→上个月，期→上一期） */
  momPct: number | null;
  /** 同比：仅「按月」粒度有意义（去年同月） */
  yoyPct: number | null;
}

/** 区间聚合（与数据点上限无关，始终覆盖整个所选区间）。 */
export interface TrendAggregate {
  drawCount: number;
  salesCount: number;
  totalSalesCents: number | null;
  avgPoolCents: number | null;
  maxPoolCents: number | null;
}

export interface TrendSummary extends TrendAggregate {
  bucketCount: number;
  /** 0–100，四舍五入到整数 */
  salesCoveragePct: number;
  avgSalesCents: number | null;
}

export const TREND_GRANULARITY_LABELS: Record<TrendGranularity, string> = {
  year: '年度',
  month: '月度',
  draw: '按期',
};

export const TREND_PRESET_LABELS: Record<TrendPreset, string> = {
  all: '全部',
  '1y': '近 1 年',
  '3y': '近 3 年',
  '5y': '近 5 年',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function pick(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时区的 YYYY-MM-DD；不经过 `toISOString`，避免时区把日期挪一天。 */
function isoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 校验 YYYY-MM-DD 且日期真实存在（排除 2024-02-31 这种滚动溢出）。 */
export function normalizeDate(value: string | null | undefined): string | null {
  if (!value || !DATE_RE.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) {
    return null;
  }
  return value;
}

/** 预设区间的起止日期；`all` 返回两端 null。 */
export function presetRange(
  granularity: TrendGranularity,
  preset: TrendPreset,
  today: Date,
): { from: string | null; to: string | null } {
  if (preset === 'all') return { from: null, to: null };
  const to = isoDate(today);

  if (granularity === 'year') {
    const yearsBack = preset === '1y' ? 0 : preset === '3y' ? 2 : 4;
    return { from: `${today.getFullYear() - yearsBack}-01-01`, to };
  }

  if (granularity === 'month') {
    const monthsBack = preset === '1y' ? 11 : preset === '3y' ? 35 : 59;
    const start = new Date(today.getFullYear(), today.getMonth() - monthsBack, 1);
    return { from: isoDate(start), to };
  }

  const daysBack = preset === '1y' ? 364 : preset === '3y' ? 1095 : 1826;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack);
  return { from: isoDate(start), to };
}

/**
 * 从 URL searchParams 解析趋势页参数。
 * 自定义起止日期优先于预设；起止颠倒时自动交换，非法日期被忽略。
 */
export function parseTrendQuery(
  searchParams: Record<string, string | string[] | undefined>,
  today: Date = new Date(),
): TrendQuery {
  const rawGranularity = pick(searchParams.g);
  const granularity: TrendGranularity = (TREND_GRANULARITIES as readonly string[]).includes(rawGranularity ?? '')
    ? (rawGranularity as TrendGranularity)
    : 'year';

  let from = normalizeDate(pick(searchParams.from));
  let to = normalizeDate(pick(searchParams.to));

  if (from !== null || to !== null) {
    if (from !== null && to !== null && from > to) {
      [from, to] = [to, from];
    }
    return { granularity, preset: 'all', from, to };
  }

  const rawPreset = pick(searchParams.range);
  const preset: TrendPreset = (TREND_PRESETS as readonly string[]).includes(rawPreset ?? '')
    ? (rawPreset as TrendPreset)
    : 'all';
  const range = presetRange(granularity, preset, today);
  return { granularity, preset, from: range.from, to: range.to };
}

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const next = new Date(year, month - 1, day + days);
  return isoDate(next);
}

/** 把区间起点对齐到粒度起点（年度 → 1 月 1 日；月度 → 当月 1 日）。 */
export function snapFrom(granularity: TrendGranularity, from: string | null): string | null {
  if (from === null) return null;
  if (granularity === 'year') return `${from.slice(0, 4)}-01-01`;
  if (granularity === 'month') return `${from.slice(0, 7)}-01`;
  return from;
}

/** 把区间终点对齐到粒度结束，返回半开区间的排他上界。 */
export function snapToExclusive(granularity: TrendGranularity, to: string | null): string | null {
  if (to === null) return null;
  if (granularity === 'year') return `${Number(to.slice(0, 4)) + 1}-01-01`;
  if (granularity === 'month') {
    const year = Number(to.slice(0, 4));
    const month = Number(to.slice(5, 7));
    // new Date(year, month, 1)：month 是 0 基的「下一个月」
    return isoDate(new Date(year, month, 1));
  }
  return addDays(to, 1);
}

/**
 * 为了算出第一个可见周期的环比/同比，需要把查询起点再往前扩一格：
 * - 年度：上一年 1 月 1 日
 * - 月度：去年同月 1 日（环比只需上个月，同比需要 12 个月前，取更早的那个）
 * - 按期：不扩（上一期就是区间内的上一行）
 */
export function baselineFrom(granularity: TrendGranularity, snappedFrom: string | null): string | null {
  if (snappedFrom === null) return null;
  if (granularity === 'year') return `${Number(snappedFrom.slice(0, 4)) - 1}-01-01`;
  if (granularity === 'month') {
    const year = Number(snappedFrom.slice(0, 4));
    const month = Number(snappedFrom.slice(5, 7));
    return isoDate(new Date(year, month - 1 - 12, 1));
  }
  return snappedFrom;
}

/** 聚合键 → 可见性过滤键；「按期」的 key 含期号，不能用字符串比较过滤。 */
export function fromKeyFor(granularity: TrendGranularity, snappedFrom: string | null): string | null {
  if (snappedFrom === null) return null;
  if (granularity === 'year') return snappedFrom.slice(0, 4);
  if (granularity === 'month') return snappedFrom.slice(0, 7);
  return null;
}

/** 从完整日期得到聚合键（与 SQL 的 LEFT(draw_date,4) / LEFT(draw_date,7) 对应）。 */
export function bucketKey(granularity: TrendGranularity, date: string): string {
  if (granularity === 'year') return date.slice(0, 4);
  if (granularity === 'month') return date.slice(0, 7);
  return date;
}

/** 由聚合键推导展示文案（SQL 只返回 key，标签在 JS 里拼，便于单测）。 */
export function describeBucket(
  granularity: TrendGranularity,
  key: string,
): { label: string; shortLabel: string; issue: string | null } {
  if (granularity === 'year') {
    return { label: `${key} 年`, shortLabel: key, issue: null };
  }
  if (granularity === 'month') {
    if (key.length < 7) return { label: key, shortLabel: key, issue: null };
    return {
      label: `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月`,
      shortLabel: `${key.slice(2, 4)}-${key.slice(5, 7)}`,
      issue: null,
    };
  }
  const separator = key.indexOf('#');
  const date = separator === -1 ? key : key.slice(0, separator);
  const issue = separator === -1 ? null : key.slice(separator + 1);
  return {
    label: issue === null ? date : `${date} · 第 ${issue} 期`,
    shortLabel: date.length >= 10 ? date.slice(5, 10) : date,
    issue,
  };
}

function previousUnitKey(granularity: 'year' | 'month', key: string): string | null {
  if (granularity === 'year') {
    const year = Number(key);
    return Number.isFinite(year) ? String(year - 1) : null;
  }
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  const previous = new Date(year, month - 2, 1);
  return `${previous.getFullYear()}-${pad(previous.getMonth() + 1)}`;
}

function sameMonthLastYearKey(key: string): string | null {
  const year = Number(key.slice(0, 4));
  const month = key.slice(5, 7);
  if (!Number.isFinite(year) || month.length !== 2) return null;
  return `${year - 1}-${month}`;
}

function pctChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null) return null;
  if (base === 0) return null;
  return ((current - base) / Math.abs(base)) * 100;
}

/**
 * 把 SQL 聚合结果补上同比/环比。
 *
 * `fromKey` 用于裁掉为了算基线而多查的周期；传 null 表示全部展示。
 * 「按期」粒度按可见列表的上一行算环比，不做跨区间补查。
 */
export function computeBuckets(
  raw: RawTrendBucket[],
  granularity: TrendGranularity,
  fromKey: string | null,
): TrendBucket[] {
  const visible = fromKey === null
    ? raw
    : raw.filter((bucket) => bucket.key >= fromKey);

  const byKey = new Map(raw.map((bucket) => [bucket.key, bucket]));

  return visible.map((bucket, index) => {
    let momBase: RawTrendBucket | undefined;
    if (granularity === 'draw') {
      momBase = index > 0 ? visible[index - 1] : undefined;
    } else {
      const previousKey = previousUnitKey(granularity, bucket.key);
      momBase = previousKey === null ? undefined : byKey.get(previousKey);
    }

    let yoyBase: RawTrendBucket | undefined;
    if (granularity === 'month') {
      const yoyKey = sameMonthLastYearKey(bucket.key);
      yoyBase = yoyKey === null ? undefined : byKey.get(yoyKey);
    }

    const avgSalesCents = bucket.salesTotalCents !== null && bucket.salesCount > 0
      ? bucket.salesTotalCents / bucket.salesCount
      : null;

    return {
      ...bucket,
      ...describeBucket(granularity, bucket.key),
      avgSalesCents,
      momPct: pctChange(bucket.salesTotalCents, momBase?.salesTotalCents ?? null),
      yoyPct: pctChange(bucket.salesTotalCents, yoyBase?.salesTotalCents ?? null),
    };
  });
}

/** 汇总指标：期数/销售额来自区间聚合 SQL，数据点数量由调用方传入。 */
export function buildSummary(aggregate: TrendAggregate, bucketCount: number): TrendSummary {
  const totalSalesCents = aggregate.totalSalesCents;
  return {
    bucketCount,
    drawCount: aggregate.drawCount,
    salesCount: aggregate.salesCount,
    salesCoveragePct: aggregate.drawCount > 0
      ? Math.round((aggregate.salesCount / aggregate.drawCount) * 100)
      : 0,
    totalSalesCents,
    avgSalesCents: totalSalesCents !== null && aggregate.salesCount > 0
      ? totalSalesCents / aggregate.salesCount
      : null,
    avgPoolCents: aggregate.avgPoolCents,
    maxPoolCents: aggregate.maxPoolCents,
  };
}

/** 金额（分）→ 自适应单位：万亿 / 亿 / 万 / 元。 */
export function formatMoney(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return '—';
  const yuan = cents / 100;
  const abs = Math.abs(yuan);
  // 全国彩种的历史累计销售额在万亿量级（双色球单项已超万亿），
  // 只到「亿」会写出 23938.01 亿元这种数字——能看但读不出量级。
  if (abs >= 1e12) return `${(yuan / 1e12).toFixed(2)} 万亿元`;
  if (abs >= 1e8) return `${(yuan / 1e8).toFixed(2)} 亿元`;
  if (abs >= 1e4) return `${(yuan / 1e4).toFixed(2)} 万元`;
  return `${Math.round(yuan).toLocaleString('zh-CN')} 元`;
}

export function formatCount(value: number): string {
  return value.toLocaleString('zh-CN');
}

export function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

/** 涨跌配色：沿用「朱红为涨、玉青为跌」。 */
export function pctTone(value: number | null): '' | 'is-up' | 'is-down' {
  if (value === null || !Number.isFinite(value) || value === 0) return '';
  return value > 0 ? 'is-up' : 'is-down';
}
