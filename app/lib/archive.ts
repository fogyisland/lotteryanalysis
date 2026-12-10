import 'server-only';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { rawRoot } from '../../src/lib/paths';

const RAW_ROOT = rawRoot();

export interface ArchiveFile {
  name: string;
  size: number;
  mtime: string;
}

/** 列出 data/raw/{game}/ 下的所有文件，按修改时间倒序 */
export function listArchives(gameCode: string): ArchiveFile[] {
  // turbopackIgnore：data/raw 是**运行时**数据目录（采集产物），不在构建产物里。
  // 不加这个注释，Turbopack 静态分析会认为这里是「动态文件系统访问」，
  // 于是把整个项目（含 public/）都 trace 进 standalone 产物，部署包白白变大。
  const dir = join(/*turbopackIgnore: true*/ RAW_ROOT, gameCode);
  let names: string[];
  try {
    names = readdirSync(/*turbopackIgnore: true*/ dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith('.'))
    .map((name) => {
      const path = join(/*turbopackIgnore: true*/ dir, name);
      const st = statSync(/*turbopackIgnore: true*/ path);
      return { name, size: st.size, mtime: st.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
}
