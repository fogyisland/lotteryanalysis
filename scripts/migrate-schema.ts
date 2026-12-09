// 显式建表 / 迁移：npm run migrate:schema
// 幂等，可安全地在每次升级后执行；不会清空或改写业务数据。
import { ensureSchema } from '../src/lib/db/client';

try {
  await ensureSchema();
  console.log('[migrate:schema] tables, columns and indexes are up to date.');
  process.exit(0);
} catch (error) {
  console.error('[migrate:schema] failed:', error);
  process.exit(1);
}
