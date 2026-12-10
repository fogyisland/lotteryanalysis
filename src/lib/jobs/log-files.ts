import { readdirSync, statSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { rawRoot } from '../paths';

const RAW_ROOT = rawRoot();
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 200;

export interface LogFileInfo {
  gameCode: string;
  name: string;
  size: number;
  modifiedAt: string;
}

function isSafeName(name: string): boolean {
  return /^[A-Za-z0-9._-]+\.log$/.test(name) && basename(name) === name;
}

/** 彩种目录只允许字母数字下划线与连字符，避免 ../ 越界。 */
function isSafeGame(code: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(code) && basename(code) === code;
}

/** 列出 `data/raw/<game>/.log/*.log`，按修改时间倒序，最多 200 条。 */
export function listLogFiles(): LogFileInfo[] {
  if (!existsSync(RAW_ROOT)) return [];

  // turbopackIgnore：data/raw 是**运行时**数据目录（采集产物），不该被打进构建产物。
  // 不加这个注释，Turbopack 会把整个 data/raw（本地可能几百 MB）trace 进 standalone。
  const files: LogFileInfo[] = [];
  for (const entry of readdirSync(/*turbopackIgnore: true*/ RAW_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const logDir = join(RAW_ROOT, entry.name, '.log');
    if (!existsSync(logDir)) continue;
    for (const file of readdirSync(/*turbopackIgnore: true*/ logDir, { withFileTypes: true })) {
      if (!file.isFile() || !isSafeName(file.name)) continue;
      try {
        const stat = statSync(join(logDir, file.name));
        files.push({
          gameCode: entry.name,
          name: file.name,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      } catch (error) {
        console.error(`[logs] 无法读取日志文件 ${file.name}：`, error);
      }
    }
  }
  return files
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .slice(0, MAX_FILES);
}

/** 读取单个日志文件（≤2MB），名称必须是安全的 .log 文件名。 */
export function readLogFile(gameCode: string, name: string): string | null {
  if (!isSafeGame(gameCode) || !isSafeName(name)) return null;
  const path = resolve(RAW_ROOT, gameCode, '.log', name);
  // 防止 ../ 越界：解析后的路径必须仍在 raw 根目录内
  if (!path.startsWith(resolve(RAW_ROOT))) return null;
  if (!existsSync(path)) return null;

  const stat = statSync(path);
  if (stat.size > MAX_LOG_BYTES) {
    return `[文件过大：${(stat.size / 1024 / 1024).toFixed(1)} MB，仅支持在线查看 ≤2 MB 的日志]\n`;
  }
  return readFileSync(path, 'utf8');
}

/** 删除早于 N 天修改的日志文件，返回 { deleted, freedBytes }。 */
export function deleteOldLogFiles(olderThanDays: number): { deleted: number; freedBytes: number } {
  if (!existsSync(RAW_ROOT)) return { deleted: 0, freedBytes: 0 };
  const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
  let deleted = 0;
  let freedBytes = 0;

  for (const entry of readdirSync(/*turbopackIgnore: true*/ RAW_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const logDir = join(RAW_ROOT, entry.name, '.log');
    if (!existsSync(logDir)) continue;
    for (const file of readdirSync(/*turbopackIgnore: true*/ logDir, { withFileTypes: true })) {
      if (!file.isFile() || !isSafeName(file.name)) continue;
      const path = join(logDir, file.name);
      try {
        const stat = statSync(path);
        if (stat.mtimeMs >= cutoff) continue;
        unlinkSync(path);
        deleted += 1;
        freedBytes += stat.size;
      } catch (error) {
        console.error(`[logs] 删除日志失败：${path}`, error);
      }
    }
  }
  return { deleted, freedBytes };
}
