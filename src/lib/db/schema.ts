/**
 * COMPATIBILITY SHIM — Task 2 transition.
 *
 * The original SQLite DDL was removed in Task 2 (moved to schema-mysql.ts in
 * MySQL dialect). This shim exists only so the existing client.ts (which
 * imports {SCHEMA, SCHEMA_POST_MIGRATION} from ./schema and is rewritten in
 * Task 3) still resolves its imports during the in-between state.
 *
 * The re-exported SCHEMA is now MySQL DDL — feeding it to better-sqlite3 will
 * fail at runtime. The existing test suite uses client.ts.openDb() and will
 * fail until Task 3 lands. Tests are NOT in scope for Task 2 (see Task 10/11).
 *
 * DO NOT write new code that imports from this file. Use './schema-mysql'.
 * Task 3 deletes this file when it rewrites client.ts.
 */
export {
  SCHEMA,
  SCHEMA_POST_MIGRATION,
  applyMigrations,
} from './schema-mysql';
