import { describe, expect, it } from 'vitest';
import {
  EXPECTED_MIGRATED_COLUMNS,
  EXPECTED_TABLES,
  inspectDatabaseSchema,
} from '../../src/lib/db/inspect';
import { INDEXES, type MySQLQueryable } from '../../src/lib/db/schema-mysql';
import { APP_SCHEMA_VERSION } from '../../src/lib/db/schema-version';

function makeMockDb(opts: {
  omitTables?: string[];
  omitCols?: string[];
  omitIndexes?: string[];
  dbVersion?: string | null;
}): MySQLQueryable {
  const omitTables = new Set(opts.omitTables ?? []);
  const omitCols = new Set(opts.omitCols ?? []);
  const omitIdx = new Set(opts.omitIndexes ?? []);

  return {
    async query(sql: string) {
      if (sql.includes('INFORMATION_SCHEMA.TABLES')) {
        const rows = EXPECTED_TABLES
          .filter((t) => !omitTables.has(t))
          .map((t, i) => ({
            TABLE_NAME: t,
            ENGINE: 'InnoDB',
            TABLE_ROWS: (i + 1) * 10,
            DATA_LENGTH: 16384,
            INDEX_LENGTH: 8192,
            TABLE_COLLATION: 'utf8mb4_unicode_ci',
          }));
        return [rows, []];
      }
      if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) {
        const rows = EXPECTED_MIGRATED_COLUMNS
          .filter((c) => !omitTables.has(c.table) && !omitCols.has(`${c.table}.${c.column}`))
          .map((c) => ({ TABLE_NAME: c.table, COLUMN_NAME: c.column }));
        return [rows, []];
      }
      if (sql.includes('INFORMATION_SCHEMA.STATISTICS')) {
        const rows = INDEXES
          .filter((idx) => !omitTables.has(idx.table) && !omitIdx.has(`${idx.table}.${idx.name}`))
          .map((idx) => ({ TABLE_NAME: idx.table, INDEX_NAME: idx.name }));
        return [rows, []];
      }
      if (sql.includes('schema_migrations')) {
        const rows = opts.dbVersion ? [{ version: opts.dbVersion }] : [];
        return [rows, []];
      }
      return [[], []];
    },
  };
}

describe('inspectDatabaseSchema', () => {
  it('表、迁移列、索引与版本全部一致时返回 isFullyUpToDate = true', async () => {
    const db = makeMockDb({ dbVersion: APP_SCHEMA_VERSION });
    const res = await inspectDatabaseSchema(db);
    expect(res.isSchemaComplete).toBe(true);
    expect(res.isFullyUpToDate).toBe(true);
    expect(res.missingTables).toEqual([]);
    expect(res.missingColumns).toEqual([]);
    expect(res.missingIndexes).toEqual([]);
    expect(res.tables).toHaveLength(EXPECTED_TABLES.length);
    expect(res.totalBytes).toBe(EXPECTED_TABLES.length * (16384 + 8192));
  });

  it('缺少表、迁移列或索引时精准报告缺失项', async () => {
    const db = makeMockDb({
      omitTables: ['mcp_tokens'],
      omitCols: ['draws.batch_id'],
      omitIndexes: ['users.idx_users_email'],
      dbVersion: '2026-08-01',
    });
    const res = await inspectDatabaseSchema(db);
    expect(res.isSchemaComplete).toBe(false);
    expect(res.isFullyUpToDate).toBe(false);
    expect(res.missingTables).toEqual(['mcp_tokens']);
    expect(res.missingColumns).toEqual([{ table: 'draws', column: 'batch_id' }]);
    expect(res.missingIndexes).toEqual([{ table: 'users', name: 'idx_users_email' }]);
    expect(res.schemaStatus.state).toBe('behind');
  });
});
