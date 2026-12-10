// LSTM 模型产物的唯一路径定义。
//
// 训练脚本（scripts/train-lstm.ts）与推理端（run-predict.ts / DlProvider）
// 必须共用同一套命名，否则会出现「训练成功但预测页仍提示模型未加载」。
//
// 约定：
//   data/models/<gameCode>-model.json   —— 拓扑 + weightsManifest（指向下面的权重名）
//   data/models/<gameCode>-weights.bin  —— 权重
//
// model.json 的 weightsManifest 里记录的是相对路径，训练脚本会把默认的
// "weights.bin" 改写为 "<gameCode>-weights.bin"，tfjs 加载时按 model.json
// 所在目录解析，因此两个文件必须始终位于同一目录。

import * as fs from 'node:fs';
import * as path from 'node:path';

export const MODELS_DIR = path.join(process.cwd(), 'data', 'models');

/**
 * 历史版本目录：data/models/history/<gameCode>/
 *
 * 每次训练都会把产物**再存一份**到这里（文件名带 jobUuid），当前生效的模型
 * 仍然是 data/models/<gameCode>-model.json。没有历史版本就无法回答
 * 「上周训练的模型和这周的预测结果差多少」。
 */
export const MODELS_HISTORY_DIR = path.join(MODELS_DIR, 'history');

export function modelPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-model.json`);
}

export function weightsPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-weights.bin`);
}

/** 历史版本的 model.json 路径。 */
export function historyModelPath(gameCode: string, version: string): string {
  return path.join(MODELS_HISTORY_DIR, gameCode, `${version}-model.json`);
}

/** 历史版本的权重路径。 */
export function historyWeightsPath(gameCode: string, version: string): string {
  return path.join(MODELS_HISTORY_DIR, gameCode, `${version}-weights.bin`);
}

/** 列出某彩种的历史版本（按版本名倒序，新的在前）。 */
export function listModelVersions(gameCode: string): string[] {
  const dir = path.join(MODELS_HISTORY_DIR, gameCode);
  try {
    return fs
      // turbopackIgnore：模型产物由「模型迁移 ZIP」在服务器上单独导入，
      // 不该被打进构建产物（每个权重文件上百 KB，历史版本会攒到几 MB）。
      .readdirSync(/*turbopackIgnore: true*/ dir)
      .filter((name) => name.endsWith('-model.json'))
      .map((name) => name.slice(0, -'-model.json'.length))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/**
 * tfjs-node 的 file:// 句柄。
 * Windows 下 path.join 产出反斜杠，统一转成正斜杠后再交给 tfjs，
 * 避免 URL 解析歧义。
 */
export function toFileUrl(filePath: string): string {
  return `file://${filePath.split(path.sep).join('/')}`;
}

/** 由 model.json 路径推导同名权重文件（<code>-model.json → <code>-weights.bin）。 */
export function weightsPathForModel(modelPathOrUrl: string): string {
  const bare = modelPathOrUrl.startsWith('file://')
    ? modelPathOrUrl.slice('file://'.length)
    : modelPathOrUrl;
  return bare.replace(/-model\.json$/i, '-weights.bin');
}
