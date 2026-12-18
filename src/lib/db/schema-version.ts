// src/lib/db/schema-version.ts
//
// 数据库结构的**版本跟踪**。
//
// ## 为什么需要
//
// 结构的自动更新（ensureSchema：建表 / 补列 / 补索引）是「缺什么补什么」的
// 自愈机制 —— 它保证**功能**是对的，但不回答运营更关心的问题：
//
//   「我这套数据库到底是哪个版本？比服务器上的程序旧还是新？」
//
// 没有版本标记时，唯一的判断方法是「去 information_schema 一个个列对比」——
// 做不到，也不该让人做。所以这里给结构一个版本号：
//
//   · 每次代码里的结构变更 → 把 APP_SCHEMA_VERSION 往上抬一个；
//   · 启动时 ensureSchema 成功后 → 把当前版本记进 schema_migrations 表；
//   · 后台「系统状态」页显示：数据库版本 / 程序期望版本 / 是否一致。
//
// 版本号用日期（2026-12-13）：一眼能看出结构是什么时候变的；
// 同一天改了两次就在后面加个字母（2026-12-13b），仍然是单调递增的字符串。

import type { Db } from './client';

/**
 * 当前代码期望的数据库结构版本。
 *
 * ⚠ **改了数据库结构就要抬这个号**（建表 / 加列 / 加索引 / 改默认值…）。
 * 没抬号的话，结构虽然被自动补上了，但版本页显示的仍是旧版本 ——
 * 运营看不出「这个库已经被更新过了」。
 */
export const APP_SCHEMA_VERSION = '2026-12-18';

/** 记录结构版本的表（由 SCHEMA 建出来）。 */
export const SCHEMA_MIGRATIONS_TABLE = 'schema_migrations';

export interface SchemaStatus {
  /** 数据库里已记录的最高版本（null = 从没记录过 = 全新库或老库）。 */
  dbVersion: string | null;
  /** 当前程序期望的版本。 */
  appVersion: string;
  /** 数据库的版本与程序的关系。 */
  state: SchemaState;
  /** 已记录的全部版本（新到旧）。 */
  applied: string[];
}

/**
 * 数据库版本与程序的关系。
 *
 * - `up-to-date`  一致
 * - `behind`      数据库比程序旧 → 重启应用会自动补齐
 * - `ahead`       数据库比程序**新** → 程序可能被回滚了（需要立刻知道）
 * - `unrecorded`  还没记录过（全新库，或老库第一次跑新版本）
 */
export type SchemaState = 'up-to-date' | 'behind' | 'ahead' | 'unrecorded';

/**
 * 记录「当前程序期望的结构版本已应用」。
 *
 * 只在 ensureSchema **成功之后**调用 —— 失败了就不能记（记了就是骗人）。
 * 用 INSERT IGNORE：同一个版本重复记录不会报错（重启多少次都只有一行）。
 */
export async function recordSchemaVersion(db: Db): Promise<void> {
  await db.query(
    `INSERT IGNORE INTO ${SCHEMA_MIGRATIONS_TABLE} (version, applied_at, note)
     VALUES (?, NOW(), ?)`,
    [APP_SCHEMA_VERSION, `应用版本 ${APP_SCHEMA_VERSION} 自动应用`],
  );
}

/**
 * 读数据库当前的结构版本。
 *
 * 表不存在（老库还没建）时返回 dbVersion=null —— 那是「还没记录过」，
 * 不是「坏了」✓。
 */
export async function getSchemaStatus(db: Db): Promise<SchemaStatus> {
  let applied: string[] = [];
  try {
    const [rows] = (await db.query(
      `SELECT version FROM ${SCHEMA_MIGRATIONS_TABLE} ORDER BY version DESC`,
    )) as [Array<{ version: string }>, unknown];
    applied = rows.map((r) => r.version);
  } catch {
    // 表还没有（老库）→ 当作「没记录过」
    applied = [];
  }
  const dbVersion = applied[0] ?? null;
  const state: SchemaState = dbVersion === null
    ? 'unrecorded'
    : dbVersion < APP_SCHEMA_VERSION
      ? 'behind'
      : dbVersion > APP_SCHEMA_VERSION
        // 数据库比程序新 → **程序被回滚了**（生产事故的常见动作）。
        // 早先这里只判 >= → 回滚后页面显示「已是最新 ✓」，把最该报警的情况
        // 伪装成正常 ✗。
        ? 'ahead'
        : 'up-to-date';
  return {
    dbVersion,
    appVersion: APP_SCHEMA_VERSION,
    state,
    applied,
  };
}
