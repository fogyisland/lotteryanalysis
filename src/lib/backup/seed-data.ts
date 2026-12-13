// src/lib/backup/seed-data.ts
//
// 历史数据包（seeds 的一部分）：部署时把导出的开奖历史 ZIP 放进约定目录，
// **初始化向导会自动发现并导入**，不用再手动去后台上传。
//
// 为什么需要它：仓库里的种子只写彩种元数据与默认设置，不含开奖历史。
// 新服务器上要灌 3.8 万期历史，有两条路：
//   · 手工去后台「备份与迁移」上传 ZIP —— 会漏（部署的人不知道要传这个文件）；
//   · 把 ZIP 放进约定目录，让初始化向导顺手导入 —— 部署步骤变成「放文件 → 走向导」。
//
// 约定目录（按顺序找，找到就用）：
//   1. $LOTTERY_SEED_DIR            —— 显式指定
//   2. /var/lib/lottery/seed        —— 生产（systemd 的 ReadWritePaths 所在处）
//   3. <应用目录>/seed-data         —— 部署时顺手丢进去的位置
//   4. <应用目录>/data/seed         —— 开发机
//
// 导入本身是幂等的（只补缺失期号、不覆盖已有数据），重复执行安全。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/client';
import { extractBackup, importBackup } from './import';

/** 约定目录的环境变量名。 */
export const SEED_DATA_DIR_ENV = 'LOTTERY_SEED_DIR';

/** 只认这些命名的文件：避免把目录里无关的 zip 当成数据包。 */
const SEED_FILE_PATTERN = /^lottery-backup.*\.(zip|json)$/i;

/** 一个待导入的历史数据包。 */
export interface SeedDataFile {
  /** 绝对路径。 */
  path: string;
  /** 文件名（展示用）。 */
  name: string;
  /** 字节数。 */
  size: number;
  /** 修改时间（毫秒）—— 新的排前面。 */
  mtimeMs: number;
}

/** 约定的候选目录（按优先级）。 */
export function seedDataDirs(cwd: string = process.cwd()): string[] {
  const dirs: string[] = [];
  const override = process.env[SEED_DATA_DIR_ENV];
  if (override && override.trim() !== '') dirs.push(override.trim());
  dirs.push('/var/lib/lottery/seed');
  dirs.push(join(cwd, 'seed-data'));
  dirs.push(join(cwd, 'data', 'seed'));
  // 应用自己写备份归档的地方（`npm run backup:export` 的默认输出目录、
  // 定时备份的归档目录，见 src/lib/backup/scheduled.ts）。
  //
  // 为什么也要找它：一份导出的历史数据最自然就落在 data/backups ——
  // 但它不在搜索路径里的话，向导第 ④ 页会**一个数据包都找不到**，
  // 初始化「成功」了却没导入任何历史数据（实测踩过：页面显示导入 0 期）。
  // 导入是幂等的（只补缺失期号），重复导入没有副作用。
  dirs.push(join(cwd, 'data', 'backups'));
  // 应用目录本身：部署时最常见的动作就是「把 ZIP scp 到 /www/lottery」——
  // 早先这个目录不在搜索路径里，于是「明明传上去了」却提示没找到。
  // 命名规则很严（必须以 lottery-backup 开头），不会误认别的文件。
  dirs.push(cwd);
  return dirs;
}

/** 一个种子目录的探查结果（用来告诉用户「为什么没找到」）。 */
export interface SeedDirProbe {
  /** 目录路径。 */
  dir: string;
  /** 目录存不存在（且能不能列）。 */
  exists: boolean;
  /** 目录里**符合命名规则**的文件数。 */
  matches: number;
  /**
   * 目录里像数据包、但**命名不匹配**的文件名（最多 3 个）。
   *
   * 为什么要有：用户最常见的困惑是「ZIP 明明在目录里，怎么说没找到」——
   * 答案往往是文件名不对（`backup.zip`、`lottery.zip`、带中文名…）。
   * 把这些名字列出来，一眼就能看出问题。
   */
  others: string[];
}

/**
 * 逐个探查种子目录：存在吗？里面有没有匹配的数据包？
 *
 * 用来在页面上说清楚「没找到数据包」的**原因**，而不是只丢一句「没找到」。
 */
export function probeSeedDirs(dirs: readonly string[]): SeedDirProbe[] {
  return dirs.map((dir) => {
    const probe: SeedDirProbe = { dir, exists: false, matches: 0, others: [] };
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return probe; // 目录不存在或读不到（权限）
    }
    probe.exists = true;
    for (const name of names) {
      if (SEED_FILE_PATTERN.test(name)) {
        probe.matches += 1;
        continue;
      }
      // 只列「像是数据包、但命名不对」的文件：
      //   · 所有 .zip（多半就是想传的备份包，只是名字不对）
      //   · 名字里带 backup / lottery / history / seed 的 .json
      // ⚠ 不要把所有 .json 都列出来 —— 应用目录里有 package.json、
      // tsconfig.json 之类，报「名字不匹配」纯属噪音。
      const looksLikeData = /\.zip$/i.test(name)
        || (/\.json$/i.test(name) && /backup|lottery|history|seed/i.test(name));
      if (looksLikeData && probe.others.length < 3) {
        probe.others.push(name);
      }
    }
    return probe;
  });
}

/**
 * 在给定目录里找出历史数据包（新的在前）。
 *
 * 目录不存在就跳过 —— 服务器上没放数据包是正常情况，不该报错。
 */
export function findSeedDataFiles(dirs: readonly string[]): SeedDataFile[] {
  const found: SeedDataFile[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue; // 目录读不到（权限等）就跳过，不该让初始化失败
    }
    for (const name of names) {
      if (!SEED_FILE_PATTERN.test(name)) continue;
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        found.push({ path, name, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        continue;
      }
    }
  }
  // 同一个文件可能在多个目录出现（不太可能，但按**文件名**去重更稳）。
  //
  // 为什么按文件名而不是按路径：应用目录与 data/backups 里可能各有一份
  // 同名的备份（比如开发机上 Up/ 里也有一份打包时带进去的）——
  // 内容一样，导入两次只是白白多花一分钟（38,543 期）。
  const unique = new Map<string, SeedDataFile>();
  for (const f of found) {
    if (!unique.has(f.name)) unique.set(f.name, f);
  }
  return [...unique.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 一个数据包的导入结果。 */
export interface SeedDataImportResult {
  /** 文件名。 */
  file: string;
  /** 是否导入成功。 */
  ok: boolean;
  /** 新导入的开奖期数。 */
  importedDraws: number;
  /** 因为已存在而跳过的期数。 */
  skippedExisting: number;
  /** 新导入的奖级条数。 */
  importedPrizeTiers: number;
  /** 新导入的中奖地区条数。 */
  importedWinnerRegions: number;
  /** 失败原因（ok = false 时）。 */
  error?: string;
}

/**
 * 导入一批历史数据包时的进度回调。
 *
 * 为什么需要：3.8 万期历史的导入要十几秒，中间没有任何反馈 ——
 * 页面只能显示「导入中」，用户不知道是卡住了还是真的在动。
 */
export interface SeedProgressInfo {
  /** 第几个文件（从 0 开始）。 */
  index: number;
  /** 一共几个文件。 */
  total: number;
  /** 文件名。 */
  file: string;
  /** 当前阶段。 */
  phase: 'read' | 'parse' | 'import';
  /** parse 之后才有：解析出了多少期。 */
  draws?: number;
  /** import 之后才有：实际写入了多少期。 */
  imported?: number;
}

/**
 * 导入一批历史数据包。
 *
 * 单个包失败不影响其它包，也不影响已经完成的建表与播种 ——
 * 结构种子比历史数据重要，失败要如实报告而不是让整个初始化失败。
 */
export async function importSeedData(
  db: Db,
  files: readonly SeedDataFile[],
  readFile: (path: string) => Buffer = readFileSync,
  onProgress?: (info: SeedProgressInfo) => void,
): Promise<SeedDataImportResult[]> {
  const results: SeedDataImportResult[] = [];
  for (const [index, file] of files.entries()) {
    try {
      onProgress?.({ index, total: files.length, file: file.name, phase: 'read' });
      const buffer = readFile(file.path);
      const backup = extractBackup(buffer, file.name);
      onProgress?.({
        index, total: files.length, file: file.name, phase: 'parse', draws: backup.draws.length,
      });
      const summary = await importBackup(db, backup);
      onProgress?.({
        index,
        total: files.length,
        file: file.name,
        phase: 'import',
        draws: backup.draws.length,
        imported: summary.importedDraws,
      });
      results.push({
        file: file.name,
        ok: true,
        importedDraws: summary.importedDraws,
        skippedExisting: summary.skippedExisting,
        importedPrizeTiers: summary.importedPrizeTiers,
        importedWinnerRegions: summary.importedWinnerRegions,
      });
    } catch (error) {
      results.push({
        file: file.name,
        ok: false,
        importedDraws: 0,
        skippedExisting: 0,
        importedPrizeTiers: 0,
        importedWinnerRegions: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
