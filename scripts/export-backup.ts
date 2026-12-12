// scripts/export-backup.ts
//
// 导出开奖数据 ZIP（部署用的一次性历史数据包）。
//
// 用法：
//   npm run backup:export                       # 写到 data/backups/lottery-backup-<时间戳>.zip
//   npm run backup:export -- D:/tmp/history.zip # 指定输出路径
//
// 包内容与后台「备份与迁移」页的下载完全一致（同一个 buildBackupZip），
// 导入端也是同一套逻辑：只补缺失期号，不覆盖本地已有数据 —— 所以重复导入安全。
//
// 为什么需要它：仓库里的种子只写彩种元数据与默认设置，**不含开奖历史**。
// 新服务器上手动导入一次这个 ZIP，之后靠每天的采集计划增量补齐。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { loadEnvFiles } from '../src/lib/mcp/load-env';

// 服务器上的配置在 /var/lib/lottery/lottery.env —— 没有这一步手工跑会连不上库。
loadEnvFiles();

import { pool } from '../src/lib/db/client';
import { buildBackupZip } from '../src/lib/backup/build';
import { backupFileName, getBackupStats } from '../src/lib/backup/export';

function parseOutputPath(argv: string[]): string {
  const flag = argv.find((arg) => arg.startsWith('--out='));
  if (flag) {
    const value = flag.slice('--out='.length).trim();
    if (value) return isAbsolute(value) ? value : resolve(process.cwd(), value);
  }
  const positional = argv.find((arg) => !arg.startsWith('-'));
  if (positional) {
    return isAbsolute(positional) ? positional : resolve(process.cwd(), positional);
  }
  return join(process.cwd(), 'data', 'backups', backupFileName());
}

async function main(): Promise<void> {
  const outPath = parseOutputPath(process.argv.slice(2));

  const stats = await getBackupStats(pool);
  console.log(
    `库内数据：${stats.gameCount} 个彩种 / ${stats.drawCount.toLocaleString('zh-CN')} 期开奖`
    + ` / ${stats.prizeTierCount.toLocaleString('zh-CN')} 条奖级`
    + ` / ${stats.winnerRegionCount.toLocaleString('zh-CN')} 条中奖地区`,
  );
  if (stats.latestFetchAt) console.log(`最新采集时间：${stats.latestFetchAt}`);

  const startedAt = Date.now();
  const zip = await buildBackupZip(pool);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, zip);

  console.log(
    `已导出：${outPath}  ${(zip.length / 1024 / 1024).toFixed(1)} MB`
    + `（用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s）`,
  );
  console.log('导入方式：服务器后台「备份与迁移」页上传本 ZIP（只补缺失期号，不覆盖已有数据）。');
}

main()
  .catch((error: unknown) => {
    console.error('[backup:export] 导出失败：', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void pool.end();
  });
