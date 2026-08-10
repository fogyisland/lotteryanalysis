import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RAW_ROOT = 'data/raw';

function pagePath(gameCode: string, page: number): string {
  return join(RAW_ROOT, gameCode, `${page}.json`);
}

/**
 * 原始响应先落盘再解析。解析规则调整后可用 --replay 从存档重建数据库，
 * 不再打官方站点——这对第二阶段的 PDF 解析尤其重要，那部分规则需要反复试错。
 */
export function saveRaw(gameCode: string, page: number, data: unknown): string {
  const path = pagePath(gameCode, page);
  mkdirSync(join(RAW_ROOT, gameCode), { recursive: true });
  writeFileSync(path, JSON.stringify(data), 'utf8');
  return path;
}

export function loadRaw(gameCode: string, page: number): unknown | null {
  const path = pagePath(gameCode, page);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function rawRef(gameCode: string, page: number): string {
  return pagePath(gameCode, page);
}
