// src/lib/predict/model-versions.ts
//
// 模型版本管理：保留最近 N 个历史版本，并列出「当前 + 历史」的全部可用模型。
//
// 为什么留历史：训练参数、数据快照、随机种子都变了，模型就变了。没有历史版本
// 就无法回答「哪个模型更准」——只能看着当前这一个版本猜。
//
// 版本命名：<时间戳>-<jobUuid>，例如 20261209-212530-b1fc1f54。
// 时间戳前缀让版本名天然按时间排序（新的在前），不用依赖文件 mtime。

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MODELS_HISTORY_DIR,
  historyModelPath,
  historyWeightsPath,
  listModelVersions,
  modelPath,
  weightsPath,
} from './model-paths';

/** 每个彩种保留的历史版本数（当前生效的模型不算在内）。 */
export const MAX_MODEL_VERSIONS = 10;

export interface ModelVersionRef {
  /** 版本标识（历史目录里的文件名前缀 / 'current'）。 */
  version: string;
  /** 是否是当前生效的模型。 */
  isCurrent: boolean;
  /** model.json 的绝对路径。 */
  modelPath: string;
  /** 展示用的时间（历史版本取文件名里的时间戳）。 */
  label: string;
}

/** 生成带时间戳前缀的版本名。 */
export function makeVersion(jobUuid: string | null, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    at.getFullYear(),
    pad(at.getMonth() + 1),
    pad(at.getDate()),
    '-',
    pad(at.getHours()),
    pad(at.getMinutes()),
    pad(at.getSeconds()),
  ].join('');
  return jobUuid ? `${stamp}-${jobUuid}` : `${stamp}-manual`;
}

/** 版本名里的时间戳（取不出来返回 null）。 */
export function versionTimestamp(version: string): string | null {
  const m = /^(\d{8}-\d{6})/.exec(version);
  return m ? m[1]! : null;
}

/** 列出某彩种所有可用的模型：当前生效的 + 历史版本（新的在前）。 */
export function listUsableModels(gameCode: string): ModelVersionRef[] {
  const refs: ModelVersionRef[] = [];
  if (fs.existsSync(modelPath(gameCode))) {
    refs.push({
      version: 'current',
      isCurrent: true,
      modelPath: modelPath(gameCode),
      label: '当前模型',
    });
  }
  for (const version of listModelVersions(gameCode)) {
    refs.push({
      version,
      isCurrent: false,
      modelPath: historyModelPath(gameCode, version),
      label: `版本 ${versionTimestamp(version) ?? version}`,
    });
  }
  return refs;
}

/**
 * 删除指定的历史版本（文件 + 可能的空目录）。
 */
export function deleteModelVersion(gameCode: string, version: string): void {
  for (const file of [
    historyModelPath(gameCode, version),
    historyWeightsPath(gameCode, version),
  ]) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      console.error(`[model-versions] 删除 ${file} 失败：`, error);
    }
  }
  try {
    const dir = path.join(MODELS_HISTORY_DIR, gameCode);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // 目录清理失败不影响主流程
  }
}

/**
 * 清理超出保留数量的历史版本（保留最近 keep 个）。
 *
 * 返回被删除的版本号。**当前生效的模型永远不动**（它在 data/models/ 根目录，
 * 不在 history/ 里）。
 *
 * 注意：按时间保留只是兜底，真正的保留策略见 version-eval.ts 的
 * selectVersionsToKeep —— 那里按**评分**择优保留。
 */
export function pruneModelVersions(gameCode: string, keep: number = MAX_MODEL_VERSIONS): string[] {
  const versions = listModelVersions(gameCode);
  if (versions.length <= keep) return [];

  const removed = versions.slice(keep).sort(); // 按时间从旧到新返回
  for (const version of removed) {
    deleteModelVersion(gameCode, version);
  }
  return removed;
}
