import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RAW_ROOT = 'data/raw';

export interface ArchiveOpts {
  batchId?: string;
}

function pagePath(gameCode: string, page: number, opts: ArchiveOpts = {}): string {
  const root = opts.batchId
    ? join(RAW_ROOT, gameCode, opts.batchId)
    : join(RAW_ROOT, gameCode);
  return join(root, `${page}.json`);
}

/**
 * 原始响应先落盘再解析。解析规则调整后可用 --replay 从存档重建数据库，
 * 不再打官方站点——这对第二阶段的 PDF 解析尤其重要，那部分规则需要反复试错。
 *
 * 传 batchId 时写到 data/raw/{game}/{batchId}/{page}.json，
 * 与无 batchId 的 legacy 路径互不干扰——便于回滚（Task 4 引入）。
 */
export function saveRaw(
  gameCode: string,
  page: number,
  data: unknown,
  opts: ArchiveOpts = {},
): string {
  const path = pagePath(gameCode, page, opts);
  mkdirSync(opts.batchId ? join(RAW_ROOT, gameCode, opts.batchId) : join(RAW_ROOT, gameCode), { recursive: true });
  writeFileSync(path, JSON.stringify(data), 'utf8');
  return path;
}

export function loadRaw(
  gameCode: string,
  page: number,
  opts: ArchiveOpts = {},
): unknown | null {
  const path = pagePath(gameCode, page, opts);
  if (!existsSync(path)) return null;
  // turbopackIgnore：data/raw 是运行时数据目录，不该被打进构建产物。
  return JSON.parse(readFileSync(/*turbopackIgnore: true*/ path, 'utf8'));
}

export function rawRef(
  gameCode: string,
  page: number,
  opts: ArchiveOpts = {},
): string {
  return pagePath(gameCode, page, opts);
}
