import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // globalSetup runs once per `vitest` invocation in a separate Node process —
    // it creates an isolated MySQL schema (`lottery_test_<timestamp>_<rand6>`),
    // runs the 7-statement SCHEMA DDL + applyMigrations + applyIndexes, and
    // writes the schema name to `test/.test-schema` for setupFiles to consume.
    // setupFiles then runs per-test-file worker and re-creates a pool bound to
    // that schema via `getTestPool()`. Splitting across two files avoids the
    // chicken-and-egg of combining module-load (setupFiles) with one-shot Node
    // script (globalSetup) in a single file.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup.ts'],
    // `output: 'standalone'` 会把整个项目（含 test/）复制到 .next/standalone/,
    // 不排除的话 vitest 会把这些副本当成真实用例再跑一遍。
    exclude: ['**/node_modules/**', '**/dist/**', '.next/**'],
  },
});
