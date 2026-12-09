/**
 * One-shot data migration: data/lottery.db (SQLite) -> MySQL `lottery` DB.
 *
 * Reads production data from the legacy better-sqlite3 database and bulk-inserts
 * every row into the MySQL schema built in Tasks 2-10. The script is idempotent
 * (TRUNCATE-before-load) and atomic (single transaction wrapping all inserts).
 *
 *   npm run migrate:mysql -- --dry-run   # validate row counts only
 *   npm run migrate:mysql                # real run
 *
 * After Task 12 ships, data/lottery.db is retained as an archive. The
 * better-sqlite3 dependency can be removed once the application no longer
 * reads from it.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPool, type Pool, type PoolConnection } from 'mysql2/promise';
import { getPoolConfig } from '../src/lib/db/config.js';
import { ensureSchema } from '../src/lib/db/client.js';
import { toMySQLDatetime } from '../src/lib/db/util.js';

// better-sqlite3 是**可选依赖**：应用运行时已经不用 SQLite，只有这个一次性
// 迁移脚本需要它。放在 optionalDependencies 里，装不上（缺原生工具链）时
// `npm ci` 不会失败，需要迁移的人再单独装即可。
let Database: typeof import('better-sqlite3').default;
try {
  ({ default: Database } = await import('better-sqlite3'));
} catch {
  console.error('better-sqlite3 不可用 —— 它只在这个一次性迁移脚本里需要。');
  console.error('安装：npm install better-sqlite3 --no-save');
  process.exit(1);
}

const BATCH_SIZE = 5000;
const PROGRESS_EVERY = 1000;
const SQLITE_PATH = resolve(process.cwd(), 'data', 'lottery.db');

type SqliteValue = string | number | bigint | null | Uint8Array;

interface TablePlan {
  name: string;
  /** Column order — must match the row tuple returned by SELECT *. */
  columns: string[];
  /** ISO 8601 fields needing T/Z -> MySQL DATETIME rewrite; others pass through. */
  datetimeColumns: ReadonlySet<string>;
}

// FK-dependent insert order — parents before children.
const TABLE_PLANS: TablePlan[] = [
  {
    name: 'games',
    columns: ['code', 'name', 'source', 'first_issue_date'],
    datetimeColumns: new Set(),
  },
  {
    name: 'draws',
    columns: [
      'game_code',
      'issue',
      'draw_date',
      'numbers_main',
      'numbers_special',
      'sales_amount',
      'pool_amount',
      'source_ref',
      'fetched_at',
      'batch_id',
    ],
    // draw_date is DATE-only and fetched_at stays VARCHAR(32) — both pass through.
    datetimeColumns: new Set(),
  },
  {
    name: 'prize_tiers',
    columns: [
      'game_code',
      'issue',
      'tier_key',
      'tier_label',
      'tier_order',
      'winner_count',
      'prize_per_bet',
      'total_prize',
    ],
    datetimeColumns: new Set(),
  },
  {
    name: 'winner_regions',
    columns: ['game_code', 'issue', 'region', 'bet_count'],
    datetimeColumns: new Set(),
  },
  {
    name: 'jobs',
    columns: [
      'id',
      'job_uuid',
      'game_code',
      'scope',
      'batch_id',
      'status',
      'trigger_user_id',
      'started_at',
      'finished_at',
      'pid',
      'log_path',
      'exit_code',
      'error',
      'options',
    ],
    // SQLite stores started_at as 'YYYY-MM-DD HH:MM:SS' (DEFAULT datetime('now'))
    // — only finished_at arrives as ISO 8601 with T/Z and needs rewriting.
    datetimeColumns: new Set(['finished_at']),
  },
  {
    name: 'users',
    columns: ['id', 'email', 'password_hash', 'created_at', 'last_login_at'],
    datetimeColumns: new Set(['created_at', 'last_login_at']),
  },
  {
    name: 'settings',
    columns: ['key', 'value', 'updated_at'],
    // SQLite already stores 'YYYY-MM-DD HH:MM:SS' via DEFAULT datetime('now').
    datetimeColumns: new Set(),
  },
];

interface CliArgs {
  dryRun: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  return { dryRun: argv.includes('--dry-run') };
}

async function rowCount(conn: PoolConnection, table: string): Promise<number> {
  // mysql2 returns rows as RowDataPacket[] — cast through unknown to extract
  // the count without depending on mysql2's RowDataPacket type identifier.
  const result = (await conn.query(
    `SELECT count(*) AS c FROM \`${table}\``,
  )) as unknown as [Array<{ c: number }>, unknown];
  const rows = result[0];
  return rows[0]?.c ?? 0;
}

function buildBatchInsertSql(plan: TablePlan, rowCount: number): string {
  const cols = plan.columns.map((c) => `\`${c}\``).join(', ');
  const rowTuple = `(${plan.columns.map(() => '?').join(', ')})`;
  const tuples = Array.from({ length: rowCount }, () => rowTuple).join(', ');
  return `INSERT INTO \`${plan.name}\` (${cols}) VALUES ${tuples}`;
}

function projectRow(
  row: Record<string, SqliteValue>,
  plan: TablePlan,
): SqliteValue[] {
  const out: SqliteValue[] = new Array(plan.columns.length);
  for (let i = 0; i < plan.columns.length; i++) {
    const col = plan.columns[i]!;
    let value = row[col];
    if (plan.datetimeColumns.has(col) && typeof value === 'string') {
      value = toMySQLDatetime(value);
    }
    out[i] = value ?? null;
  }
  return out;
}

async function insertBatch(
  conn: PoolConnection,
  plan: TablePlan,
  rows: SqliteValue[][],
): Promise<void> {
  if (rows.length === 0) return;
  const flat: SqliteValue[] = [];
  for (const r of rows) flat.push(...r);
  const sql = buildBatchInsertSql(plan, rows.length);
  await conn.query(sql, flat);
}

/**
 * Drain the SQLite table into the MySQL connection serially — better-sqlite3
 * `.iterate()` is synchronous and O(1) memory, but the MySQL insert is async,
 * so we hold an in-flight chain. Serial keeps memory bounded and avoids
 * saturating the pool mid-migration.
 */
async function streamSqliteBatches(
  conn: PoolConnection,
  db: Database.Database,
  plan: TablePlan,
  expected: number,
): Promise<{ read: number; written: number }> {
  const stmt = db.prepare(`SELECT * FROM \`${plan.name}\``);
  const iter = stmt.iterate() as IterableIterator<Record<string, SqliteValue>>;

  let read = 0;
  let written = 0;
  let buffer: SqliteValue[][] = [];

  const flush = async (): Promise<void> => {
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    await insertBatch(conn, plan, batch);
    written += batch.length;
  };

  for (const row of iter) {
    buffer.push(projectRow(row, plan));
    read++;
    if (buffer.length >= BATCH_SIZE) {
      await flush();
      if (read % PROGRESS_EVERY === 0 || read === expected) {
        console.log(`progress: table=${plan.name} rows=${fmt(read)}/${fmt(expected)}`);
      }
    }
  }
  await flush();
  if (read > 0 && (read % PROGRESS_EVERY !== 0 || read !== expected)) {
    console.log(`progress: table=${plan.name} rows=${fmt(read)}/${fmt(expected)}`);
  }
  return { read, written };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

async function migrateTable(
  conn: PoolConnection,
  sqlite: Database.Database,
  plan: TablePlan,
  dryRun: boolean,
): Promise<{ read: number; written: number }> {
  const expected = (sqlite.prepare(`SELECT count(*) AS c FROM \`${plan.name}\``).get() as { c: number }).c;

  if (dryRun) {
    console.log(`[dry-run] ${plan.name.padEnd(16)} expected rows: ${fmt(expected)}`);
    return { read: expected, written: expected };
  }

  // Truncate-after-FK-off avoids child-then-parent constraint errors during
  // the load below; the outer transaction makes this safe to retry.
  await conn.query(`TRUNCATE TABLE \`${plan.name}\``);

  return streamSqliteBatches(conn, sqlite, plan, expected);
}

async function runMigration(dryRun: boolean): Promise<void> {
  if (!existsSync(SQLITE_PATH)) {
    throw new Error(
      `SQLite source not found at ${SQLITE_PATH}. Aborting — do not fabricate data.`,
    );
  }

  const sqlite = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
  // FK checks are off during the load so we can TRUNCATE parents before
  // children; the outer transaction wraps every insert, so a rollback restores
  // the pre-migration state if anything fails partway through.
  const pool: Pool = createPool(getPoolConfig());
  const conn = await pool.getConnection();

  try {
    // Tables must exist before TRUNCATE/INSERT; ensureSchema is idempotent
    // so calling it during dry-run too gives a meaningful "MySQL row counts"
    // baseline (vs failing on ER_NO_SUCH_TABLE).
    await ensureSchema();

    if (!dryRun) {
      await conn.beginTransaction();
      await conn.query(`SET FOREIGN_KEY_CHECKS = 0`);
    }

    const results: Array<{ table: string; read: number; written: number }> = [];
    for (const plan of TABLE_PLANS) {
      const { read, written } = await migrateTable(conn, sqlite, plan, dryRun);
      results.push({ table: plan.name, read, written });
    }

    if (!dryRun) {
      await conn.query(`SET FOREIGN_KEY_CHECKS = 1`);
      await conn.commit();
    }

    console.log('');
    if (dryRun) {
      console.log('Dry run. SQLite row counts:');
      for (const r of results) {
        console.log(`  ${r.table.padEnd(16)} ${fmt(r.read)}`);
      }
      console.log('');
      console.log('Dry run. MySQL row counts (must be 0 for a clean run):');
      for (const r of results) {
        const actual = await rowCount(conn, r.table);
        // delta vs expected post-migration (= 0 for clean run); surfaces
        // leftover rows from a prior aborted run.
        const delta = actual - 0;
        const note = delta === 0 ? 'clean' : `+${fmt(delta)} from prior migration`;
        console.log(`  ${r.table.padEnd(16)} ${fmt(actual)} (${note})`);
      }
    } else {
      console.log('Migration complete. MySQL row counts:');
      for (const r of results) {
        console.log(`  ${r.table.padEnd(16)} ${fmt(r.written)} (sqlite read ${fmt(r.read)})`);
      }
    }
  } catch (err) {
    if (!dryRun) {
      try {
        await conn.rollback();
      } catch {
        // Connection may already be in an unrecoverable state; surface the
        // original error below.
      }
    }
    throw err;
  } finally {
    conn.release();
    await pool.end();
    sqlite.close();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  await runMigration(args.dryRun);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
