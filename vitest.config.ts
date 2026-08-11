import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `output: 'standalone'` 会把整个项目（含 test/）复制到 .next/standalone/，
    // 不排除的话 vitest 会把这些副本当成真实用例再跑一遍。
    exclude: ['**/node_modules/**', '**/dist/**', '.next/**'],
  },
});
