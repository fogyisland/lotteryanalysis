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

import * as path from 'node:path';

export const MODELS_DIR = path.join(process.cwd(), 'data', 'models');

export function modelPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-model.json`);
}

export function weightsPath(gameCode: string): string {
  return path.join(MODELS_DIR, `${gameCode}-weights.bin`);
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
