import { describe, it, expect } from 'vitest';
import { getTestPool } from './setup.js';

/**
 * Meta-test for the test infrastructure itself. Verifies that:
 *   1. globalSetup ran (schema name is written to test/.test-schema).
 *   2. The 7-statement SCHEMA DDL executed past statement 1 (proves the
 *      `multipleStatements: true` fix in getPoolConfig() is in place — without
 *      it, only the `games` table would exist and we'd see 1, not 7).
 *   3. The test pool can connect to the isolated schema.
 *
 * After Task 11 lands and the 18 real tests exercise this surface, this file
 * can be deleted or kept as a permanent sanity check.
 */
describe('test infrastructure smoke', () => {
  it('test schema has 18 tables', async () => {
    const pool = getTestPool();
    const [rows] = (await pool.query('SHOW TABLES')) as [Array<Record<string, unknown>>, unknown];
    // games / draws / prize_tiers / winner_regions / users / jobs / model_train_jobs /
    // settings / login_attempts / audit_log / predict_runs / collect_plans /
    // train_plans / train_queue / model_predictions / mcp_tokens / model_forward_evaluations
    expect(rows).toHaveLength(18);
  }, 20_000);
});
