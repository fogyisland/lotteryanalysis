// 手动补种：npm run seed
// 幂等，不会覆盖已有彩种数据与用户修改过的设置。
//
// 先跑 ensureSchema()：空库上 games 表还不存在，直接播种会报
// "Table 'lottery.games' doesn't exist"。ensureSchema 建表 + 补列 + 建索引，
// 全部幂等，老库上跑也安全。
import { loadEnvFiles } from '../src/lib/mcp/load-env';

// 服务器上的配置在应用目录的 .env（或旧部署的 /var/lib/lottery/lottery.env），
// 应用目录里可能没有 .env.local —— 没有这一步，手工跑会连不上库。
loadEnvFiles();

import { ensureSchema, pool } from '../src/lib/db/client';
import { seedDatabase } from '../src/lib/db/seed';

await ensureSchema();
const result = await seedDatabase(pool);
console.log(
  `[seed] games inserted: ${result.gamesInserted}, settings inserted: ${result.settingsInserted},`
  + ` collect plans: ${result.plansInserted}, train plans: ${result.trainPlansInserted},`
  + ` sources normalized: ${result.sourcesNormalized}`,
);
process.exit(0);
