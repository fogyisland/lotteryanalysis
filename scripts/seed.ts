// 手动补种：npm run seed
// 幂等，不会覆盖已有彩种数据与用户修改过的设置。
import { pool } from '../src/lib/db/client';
import { seedDatabase } from '../src/lib/db/seed';

const result = await seedDatabase(pool);
console.log(
  `[seed] games inserted: ${result.gamesInserted}, settings inserted: ${result.settingsInserted}`,
);
process.exit(0);
