import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import type { Db } from '../db/client';
import { getBackupConfig, getLastBackupDate, markBackupToday } from '../settings';
import { fireWebhook } from '../scheduler/alerts';
import { buildBackupZip } from './build';
import { backupFileName } from './export';

export const BACKUP_DIR = join(process.cwd(), 'data', 'backups');
const ARCHIVE_RE = /^lottery-backup-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/;

export interface BackupArchiveInfo {
  name: string;
  size: number;
  modifiedAt: string;
}

/** 生成一份服务端备份并清理超出保留份数的旧归档。 */
export async function createBackupArchive(
  db: Db,
  now: Date = new Date(),
): Promise<{ name: string; bytes: number }> {
  const zip = await buildBackupZip(db);
  mkdirSync(BACKUP_DIR, { recursive: true });
  const name = backupFileName(now);
  const path = join(BACKUP_DIR, name);
  writeFileSync(path, zip);

  const keep = (await getBackupConfig(db)).keep;
  const archives = listBackupArchives();
  for (const archive of archives.slice(keep)) {
    try {
      unlinkSync(join(BACKUP_DIR, archive.name));
    } catch (error) {
      console.error(`[backup] 删除旧归档失败：${archive.name}`, error);
    }
  }
  return { name, bytes: zip.length };
}

/** 列出定时备份归档，按修改时间倒序。 */
export function listBackupArchives(): BackupArchiveInfo[] {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(/*turbopackIgnore: true*/ BACKUP_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && ARCHIVE_RE.test(entry.name))
    .map((entry) => {
      const stat = statSync(join(BACKUP_DIR, entry.name));
      return {
        name: entry.name,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

/** 读取归档内容；名称必须匹配固定的备份文件名格式。 */
export function readBackupArchive(name: string): Buffer | null {
  if (!ARCHIVE_RE.test(name) || basename(name) !== name) return null;
  const path = resolve(BACKUP_DIR, name);
  if (!path.startsWith(resolve(BACKUP_DIR)) || !existsSync(path)) return null;
  return readFileSync(path);
}

/**
 * 调度入口：满足「启用 + 到点 + 今天没跑过」时生成备份。
 * 返回 true 表示本次触发成功，false 表示未到点/已跑过/未启用。
 * 备份失败会上报 schedule_failed 告警并返回 false。
 */
export async function runScheduledBackup(db: Db, now: Date = new Date()): Promise<boolean> {
  const cfg = await getBackupConfig(db);
  if (!cfg.enabled) return false;

  const [hh, mm] = cfg.fireAt.split(':').map(Number) as [number, number];
  const fireAt = new Date(now);
  fireAt.setHours(hh, mm, 0, 0);
  if (now < fireAt) return false;

  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if ((await getLastBackupDate(db)) === today) return false;

  try {
    await createBackupArchive(db, now);
    await markBackupToday(db, now);
    return true;
  } catch (error) {
    console.error('[backup] 定时备份失败：', error);
    await fireWebhook(db, {
      source: 'lottery',
      event: 'schedule_failed',
      ts: now.toISOString(),
      data: { task: 'backup', error: String(error) },
    });
    return false;
  }
}
