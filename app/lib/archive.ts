import 'server-only';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RAW_ROOT = process.env.LOTTERY_RAW_ROOT ?? 'data/raw';

export interface ArchiveFile {
  name: string;
  size: number;
  mtime: string;
}

/** 列出 data/raw/{game}/ 下的所有文件，按修改时间倒序 */
export function listArchives(gameCode: string): ArchiveFile[] {
  const dir = join(RAW_ROOT, gameCode);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith('.'))
    .map((name) => {
      const path = join(dir, name);
      const st = statSync(path);
      return { name, size: st.size, mtime: st.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}
