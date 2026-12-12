// 显式建表 / 迁移：npm run migrate:schema
// 幂等，可安全地在每次升级后执行；不会清空或改写业务数据。
import { loadEnvFiles } from '../src/lib/mcp/load-env';

// 服务器上的配置在 /var/lib/lottery/lottery.env —— 应用目录里没有 .env.local，
// 没有这一步手工跑会连不上库。
loadEnvFiles();

import { ensureSchema } from '../src/lib/db/client';

try {
  await ensureSchema();
  console.log('[migrate:schema] tables, columns and indexes are up to date.');
  process.exit(0);
} catch (error) {
  console.error('[migrate:schema] failed:', error);
  process.exit(1);
}
