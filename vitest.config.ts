import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    // tsconfig.json 里的 "@/*" → "./*" 别名。Vite 不会自动继承 tsconfig 的
    // paths，页面里用 '@/src/...' 导入的模块在测试里会解析失败
    // （"Failed to load url @/src/lib/auth/session"）。这里补上。
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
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
    // Deviation from Task 10 brief (added by Task 11): all test files share
    // the single per-run schema, and `beforeEach` TRUNCATEs every table. With
    // vitest's default file parallelism, worker A's TRUNCATE would wipe rows
    // mid-test in worker B. The named lock in test/_lib/truncate.ts only
    // serializes within a truncate window — it doesn't prevent worker B's
    // test from running its own queries against an empty table between
    // worker A's TRUNCATE and worker A's INSERT. Forcing serial execution
    // here is the lowest-risk fix without changing the schema-per-run design.
    // The slow wall-clock cost (~10s × file count) is acceptable for a test
    // suite that's expected to scale linearly as more tables/tests are added.
    fileParallelism: false,
    // 本地 MySQL 每个语句约 150–250ms，部分用例的 beforeEach 需要截断 + 批量
    // 插入 30 期，默认 5s/10s 在串行全量运行时会偶发超时。放宽到与真实耗时
    // 匹配的上限，避免把慢 I/O 误判为失败。
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
