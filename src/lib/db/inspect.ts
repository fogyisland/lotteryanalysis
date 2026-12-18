// src/lib/db/inspect.ts
//
// 数据库结构实时核验与表空间统计。
//
// `getSchemaStatus` 只查 `schema_migrations` 记账表；本模块直接对照
// `INFORMATION_SCHEMA.TABLES / COLUMNS / STATISTICS` 核验程序期望的全部
// 表、迁移列与索引是否真实存在，避免「记账显示最新、实际缺列/缺索引」。

import { INDEXES, type MySQLQueryable } from './schema-mysql';
import { getSchemaStatus, type SchemaStatus } from './schema-version';
import type { Db } from './client';

/** 程序定义的全部业务与系统表（与 schema-mysql.ts SCHEMA 一一对应）。 */
export const EXPECTED_TABLES = [
  'games',
  'draws',
  'prize_tiers',
  'winner_regions',
  'users',
  'jobs',
  'model_train_jobs',
  'model_forward_evaluations',
  'settings',
  'login_attempts',
  'audit_log',
  'collect_plans',
  'train_plans',
  'train_queue',
  'model_predictions',
  'predict_runs',
  'mcp_tokens',
  'schema_migrations',
] as const;

export type ExpectedTableName = (typeof EXPECTED_TABLES)[number];

/** `applyMigrations` 负责补齐的历史迁移列，核验时逐一确认是否已在库。 */
export const EXPECTED_MIGRATED_COLUMNS: ReadonlyArray<{ table: ExpectedTableName; column: string }> = [
  { table: 'draws', column: 'batch_id' },
  { table: 'users', column: 'role' },
  { table: 'users', column: 'session_epoch' },
  { table: 'games', column: 'category' },
  { table: 'games', column: 'main_count' },
  { table: 'games', column: 'main_min' },
  { table: 'games', column: 'main_max' },
  { table: 'games', column: 'has_special' },
  { table: 'games', column: 'special_min' },
  { table: 'games', column: 'special_max' },
  { table: 'games', column: 'special_count' },
  { table: 'games', column: 'special_label' },
  { table: 'games', column: 'rule_ranges' },
  { table: 'train_plans', column: 'fire_at' },
  { table: 'train_plans', column: 'fire_days' },
  { table: 'model_train_jobs', column: 'final_loss' },
  { table: 'model_train_jobs', column: 'artifact_version' },
  { table: 'model_train_jobs', column: 'data_snapshot' },
  { table: 'model_train_jobs', column: 'train_draws' },
  { table: 'model_train_jobs', column: 'plan_code' },
  { table: 'model_predictions', column: 'probabilities' },
  { table: 'model_predictions', column: 'brier' },
  { table: 'model_predictions', column: 'target_issue' },
  { table: 'predict_runs', column: 'target_issue' },
  { table: 'predict_runs', column: 'target_draw_date' },
];

export interface TableMetric {
  name: string;
  engine: string;
  rows: number;
  dataBytes: number;
  indexBytes: number;
  totalBytes: number;
  collation: string;
  expected: boolean;
}

export interface DatabaseInspection {
  schemaStatus: SchemaStatus;
  expectedTablesCount: number;
  expectedIndexesCount: number;
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  missingIndexes: Array<{ table: string; name: string }>;
  /** 表、迁移列、索引全部存在且版本不为 behind/unrecorded 时为 true。 */
  isSchemaComplete: boolean;
  isFullyUpToDate: boolean;
  tables: TableMetric[];
  totalDataBytes: number;
  totalIndexBytes: number;
  totalBytes: number;
}

/**
 * 检查当前数据库是否完整且与代码期望结构一致。
 */
export async function inspectDatabaseSchema(db: MySQLQueryable): Promise<DatabaseInspection> {
  const [tableRowsRes, colRowsRes, idxRowsRes, schemaStatus] = await Promise.all([
    db.query(
      `SELECT TABLE_NAME, ENGINE, TABLE_ROWS, DATA_LENGTH, INDEX_LENGTH, TABLE_COLLATION
         FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
        ORDER BY TABLE_NAME ASC`,
    ),
    db.query(
      `SELECT TABLE_NAME, COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()`,
    ),
    db.query(
      `SELECT DISTINCT TABLE_NAME, INDEX_NAME
         FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()`,
    ),
    getSchemaStatus(db as Db),
  ]);

  const rawTables = (tableRowsRes as [Array<{
    TABLE_NAME: string;
    ENGINE: string | null;
    TABLE_ROWS: number | null;
    DATA_LENGTH: number | null;
    INDEX_LENGTH: number | null;
    TABLE_COLLATION: string | null;
  }>, unknown])[0];

  const rawCols = (colRowsRes as [Array<{ TABLE_NAME: string; COLUMN_NAME: string }>, unknown])[0];
  const rawIdx = (idxRowsRes as [Array<{ TABLE_NAME: string; INDEX_NAME: string }>, unknown])[0];

  const expectedSet = new Set<string>(EXPECTED_TABLES);
  const existingTables = new Set(rawTables.map((t) => t.TABLE_NAME));
  const existingCols = new Set(rawCols.map((c) => `${c.TABLE_NAME}.${c.COLUMN_NAME}`));
  const existingIdx = new Set(rawIdx.map((i) => `${i.TABLE_NAME}.${i.INDEX_NAME}`));

  const missingTables = EXPECTED_TABLES.filter((t) => !existingTables.has(t));
  const missingColumns = EXPECTED_MIGRATED_COLUMNS.filter(
    (c) => existingTables.has(c.table) && !existingCols.has(`${c.table}.${c.column}`),
  );
  const missingIndexes = INDEXES
    .filter((i) => existingTables.has(i.table) && !existingIdx.has(`${i.table}.${i.name}`))
    .map((i) => ({ table: i.table, name: i.name }));

  let totalDataBytes = 0;
  let totalIndexBytes = 0;
  const tables: TableMetric[] = rawTables.map((row) => {
    const dataBytes = Number(row.DATA_LENGTH ?? 0) || 0;
    const indexBytes = Number(row.INDEX_LENGTH ?? 0) || 0;
    totalDataBytes += dataBytes;
    totalIndexBytes += indexBytes;
    return {
      name: row.TABLE_NAME,
      engine: row.ENGINE ?? '—',
      rows: Number(row.TABLE_ROWS ?? 0) || 0,
      dataBytes,
      indexBytes,
      totalBytes: dataBytes + indexBytes,
      collation: row.TABLE_COLLATION ?? '—',
      expected: expectedSet.has(row.TABLE_NAME),
    };
  });

  const isSchemaComplete =
    missingTables.length === 0
    && missingColumns.length === 0
    && missingIndexes.length === 0;
  const isFullyUpToDate =
    isSchemaComplete && schemaStatus.state === 'up-to-date';

  return {
    schemaStatus,
    expectedTablesCount: EXPECTED_TABLES.length,
    expectedIndexesCount: INDEXES.length,
    missingTables,
    missingColumns,
    missingIndexes,
    isSchemaComplete,
    isFullyUpToDate,
    tables,
    totalDataBytes,
    totalIndexBytes,
    totalBytes: totalDataBytes + totalIndexBytes,
  };
}
