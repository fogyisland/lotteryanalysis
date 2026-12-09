import type { Db } from '../db/client';
import { collectBackup } from './export';
import { createZip } from './zip';

export const BACKUP_README = [
  '洛书数洛 · 开奖数据备份',
  '',
  '归档结构：',
  '  lottery-backup.json  全部彩种、开奖、奖级与中奖地区数据',
  '  README.txt           本说明',
  '',
  '导入方式：后台「备份与迁移」页上传本 ZIP。',
  '导入只会补齐缺失期号，不会覆盖本地已有数据。',
].join('\n');

/** 组装备份 ZIP（下载与定时备份共用，避免两条路径产生格式差异）。 */
export async function buildBackupZip(db: Db): Promise<Buffer> {
  const backup = await collectBackup(db);
  return createZip([
    { name: 'lottery-backup.json', data: JSON.stringify(backup, null, 2) },
    { name: 'README.txt', data: BACKUP_README },
  ]);
}
