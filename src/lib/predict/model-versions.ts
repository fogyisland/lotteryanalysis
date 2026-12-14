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
  weightsPathForModel,
  zoneModelPath,
  type ModelZone,
} from './model-paths';
import { readTrainingMeta } from './tf';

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

/**
 * 当前生效模型在评测记录里的版本标识。
 *
 * 训练时每个模型都会写 `trainingMeta.version`，并同时把同一份产物复制到
 * history/ 目录。因此「当前模型」和最新的历史版本**其实是同一份权重** ——
 * 评测记录必须按 trainingMeta.version 归身份，不能再统一写成 'current'，
 * 否则重训后新旧 current 的命中与 Brier 会被聚合到同一行，「同参数同数据
 * 才能比」的前提就失效了。
 *
 * 老模型（训练时还没写元数据）读不到 version，退回 'current' —— 这种模型
 * 无法区分身份，只能沿用旧口径。
 */
export function currentModelVersionId(gameCode: string, zone: ModelZone = 'main'): string {
  const meta = readTrainingMeta(zoneModelPath(gameCode, zone));
  return meta?.version ?? 'current';
}

/** 模型文件与权重文件是否成对存在（缺一个加载就会失败）。 */
export function modelFilesPresent(modelFilePath: string): boolean {
  return fs.existsSync(modelFilePath) && fs.existsSync(weightsPathForModel(modelFilePath));
}

/**
 * 版本名能不能直接当文件名用。
 *
 * 版本号会拼进 `history/<彩种>/<版本>-model.json` 的路径里，而它来自模型文件
 * 里的 `trainingMeta.version`（模型包可以由管理员上传，内容不完全可信）。
 * 只放行字母数字与 `._-`，并卡长度：`../../etc/passwd` 这类名字必须在写盘前挡住。
 */
function isSafeVersionName(version: string): boolean {
  return version.length > 0 && version.length <= 96 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version);
}

/**
 * 把「当前生效的模型」归档进历史目录，返回归档用的版本号（没法归档时 null）。
 *
 * 什么时候需要：**导入模型包会覆盖** `data/models/<彩种>-*`。训练流程自己会把
 * 旧产物复制到 history/，但导入走的是另一条路 —— 不归档的话，被覆盖的那份权重
 * 就永久消失，而它此前已经产生过评测记录（预测页「选择历史版本」里那些分数的
 * 归属模型再也加载不出来，只能显示「不可用」）。
 *
 * 幂等：同名历史版本已存在时不动它（训练导入同一份模型不该反复改写归档）。
 */
export function archiveCurrentModel(gameCode: string, zone: ModelZone = 'main'): string | null {
  const version = currentModelVersionId(gameCode, zone);
  // 老模型没有 trainingMeta.version —— 没有名字就没法归档，只能沿用旧口径。
  if (version === 'current') return null;
  if (!isSafeVersionName(version)) {
    console.warn(`[model-versions] ${gameCode} 的版本号不安全（${version}），跳过归档`);
    return null;
  }

  const sourceModel = zoneModelPath(gameCode, zone);
  const sourceWeights = weightsPathForModel(sourceModel);
  if (!modelFilesPresent(sourceModel)) return null;

  const targetModel = historyModelPath(gameCode, version, zone);
  const targetWeights = historyWeightsPath(gameCode, version, zone);
  if (fs.existsSync(targetModel) && fs.existsSync(targetWeights)) return version;

  try {
    const raw = JSON.parse(fs.readFileSync(sourceModel, 'utf8')) as {
      weightsManifest?: Array<{ paths?: string[] }>;
    };
    // 历史副本必须指向**它自己目录下的**权重文件名，否则 tfjs 会去找当前模型的权重
    // （两份权重一旦不同，评测出来的就是「旧拓扑 + 新权重」的假结果）。
    for (const group of raw.weightsManifest ?? []) {
      if (Array.isArray(group.paths) && group.paths.length > 0) {
        group.paths = [`${version}-weights.bin`];
      }
    }
    fs.mkdirSync(path.dirname(targetModel), { recursive: true });
    fs.writeFileSync(targetModel, JSON.stringify(raw), 'utf8');
    fs.copyFileSync(sourceWeights, targetWeights);
    return version;
  } catch (error) {
    console.error(`[model-versions] ${gameCode} 归档当前模型失败（导入继续）：`, error);
    return null;
  }
}

/** 列出某彩种所有可用的模型：当前生效的 + 历史版本（新的在前）。 */
export function listUsableModels(gameCode: string, zone: ModelZone = 'main'): ModelVersionRef[] {
  const refs: ModelVersionRef[] = [];
  const currentVersion = currentModelVersionId(gameCode, zone);
  const currentPath = zoneModelPath(gameCode, zone);
  if (fs.existsSync(currentPath)) {
    refs.push({
      // 真实版本号；没有训练元数据时是 'current'（见上面的说明）。
      version: currentVersion,
      isCurrent: true,
      modelPath: currentPath,
      label: zone === 'special' ? '当前特别号模型' : '当前模型',
    });
  }
  for (const version of listModelVersions(gameCode, zone)) {
    // 训练会把当前模型再复制一份到 history/，同名版本是同一份权重：
    // 列两遍会让评测把同一次预测记录成两行。跳过它，等重训后它自然变成
    // 「历史版本」，前后身份仍然一致。
    if (currentVersion !== 'current' && version === currentVersion) continue;
    refs.push({
      version,
      isCurrent: false,
      modelPath: historyModelPath(gameCode, version, zone),
      label: `版本 ${versionTimestamp(version) ?? version}`,
    });
  }
  return refs;
}

/**
 * 删除指定的历史版本（文件 + 可能的空目录）。
 */
export function deleteModelVersion(gameCode: string, version: string, zone: ModelZone = 'main'): void {
  for (const file of [
    historyModelPath(gameCode, version, zone),
    historyWeightsPath(gameCode, version, zone),
  ]) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      console.error(`[model-versions] 删除 ${file} 失败：`, error);
    }
  }
  try {
    const zoneDir = zone === 'special' ? ['special'] : [];
    const dir = path.join(MODELS_HISTORY_DIR, gameCode, ...zoneDir);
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
export function pruneModelVersions(
  gameCode: string,
  keep: number = MAX_MODEL_VERSIONS,
  zone: ModelZone = 'main',
): string[] {
  const versions = listModelVersions(gameCode, zone);
  if (versions.length <= keep) return [];

  const removed = versions.slice(keep).sort(); // 按时间从旧到新返回
  for (const version of removed) {
    deleteModelVersion(gameCode, version, zone);
  }
  return removed;
}
