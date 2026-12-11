// src/lib/lottery/shards.ts
//
// 数据分片：把一个彩种的历史切成「现行数据」与「历史遗留数据」两片。
//
// 为什么要分片：分片边界来自彩种目录的 `trustedHistoryFrom`，
// 标记的是「这段历史数据的口径与现行玩法不一致 / 已知有系统性偏差」。
// 大乐透是唯一有分片的彩种 —— 2014-01-01 之前的公开历史数据被上游
// 从旧「前区 6 + 后区 1」改写成了「5+2」形状，改写有损，主号分布
// 系统性偏离均匀分布（实测 χ²/df ≈ 7.6，而 2014 年起是 0.99）。
//
// 分片的两个约定：
//   1. **现行分片（current）参与一切运算**：频次分析、随机性检验、
//      模型训练、预测输入都只读现行分片。
//   2. **遗留分片（legacy）只保留供查阅**：数据仍在库里、可以在后台
//      翻阅与导出，但任何统计结论都不建立在它之上。
//
// 纯函数模块：不查库、不含随机性，可直接单测。

import { CATALOG, getTrustedHistoryFrom } from './catalog';

/** 分片标识。 */
export type ShardId = 'current' | 'legacy';

/** 一个彩种的历史分片。 */
export interface DataShard {
  id: ShardId;
  /** 界面上的名字。 */
  label: string;
  /** 起始日期（含）；null = 不限。 */
  from: string | null;
  /** 结束日期（含）；null = 不限。 */
  to: string | null;
  /** 是否参与运算。 */
  participates: boolean;
  /** 隔离原因（展示用）；null = 无需隔离。 */
  note: string | null;
}

/**
 * 各彩种遗留分片的成因说明。
 *
 * 写清楚「为什么隔离」比只写「不参与统计」重要得多 ——
 * 否则读者会以为平台在藏数据。
 */
const LEGACY_NOTES: Record<string, string> = {
  dlt:
    '上游把旧「前区 6 + 后区 1」玩法期（2007–2012）的开奖结果改写成现行「5+2」形状时丢了信息，'
    + '主号分布系统性偏离均匀分布（实测 χ²/df ≈ 7.6，2014 年起为 0.99）。'
    + '数据本身保留备查，但不参与频次统计、随机性检验与模型训练。',
};

/**
 * 取某个彩种的历史分片列表（现行在前）。
 *
 * 没有 `trustedHistoryFrom` 的彩种只有一个分片（全部数据都是现行数据）。
 */
export function getDataShards(code: string): DataShard[] {
  const boundary = getTrustedHistoryFrom(code);
  if (!boundary) {
    return [
      {
        id: 'current',
        label: '现行数据',
        from: null,
        to: null,
        participates: true,
        note: null,
      },
    ];
  }
  return [
    {
      id: 'current',
      label: '现行数据',
      from: boundary,
      to: null,
      participates: true,
      note: null,
    },
    {
      id: 'legacy',
      label: '历史遗留数据',
      from: null,
      to: boundary,
      participates: false,
      note: LEGACY_NOTES[code] ?? '这段历史数据的口径与现行玩法不一致。',
    },
  ];
}

/**
 * 某一期开奖属于哪个分片。
 *
 * 边界是「含」现行起点：draw_date >= trustedHistoryFrom 算现行数据。
 */
export function getShardOfDraw(code: string, drawDate: string): ShardId {
  const boundary = getTrustedHistoryFrom(code);
  if (!boundary) return 'current';
  return drawDate >= boundary ? 'current' : 'legacy';
}

/** 该彩种是否存在遗留分片（没有就不用在界面上提示分片）。 */
export function hasLegacyShard(code: string): boolean {
  return getTrustedHistoryFrom(code) !== null;
}

/**
 * 全平台所有有遗留分片的彩种及其边界。
 *
 * 后台的「按分片筛选」用它生成 SQL 条件 —— 边界在代码里（目录），
 * 不在数据库里，所以筛选条件是按彩种拼出来的。
 */
export function listLegacyBoundaries(): Array<{ code: string; legacyBefore: string }> {
  return CATALOG.filter((def) => def.trustedHistoryFrom !== undefined).map((def) => ({
    code: def.code,
    legacyBefore: def.trustedHistoryFrom as string,
  }));
}
