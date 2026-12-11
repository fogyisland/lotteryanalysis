// src/lib/predict/model-status.ts
//
// 「当前生效的模型是什么」—— 给前端页面用。
//
// 模型文件与权重文件必须**成对**存在（见 model-paths.ts 的约定）：
// 只剩 model.json 而权重丢了，推理端会加载失败并退回均匀分布，
// 页面如果还说「模型已就绪」就是在骗人。所以这里两个文件都查。

import * as fs from 'node:fs';
import { modelPath, weightsPath } from './model-paths';
import { readTrainingMeta } from './tf';
import type { ModelTrainingMeta } from './types';

export interface ModelStatus {
  gameCode: string;
  /** 模型文件与权重文件是否成对存在。 */
  present: boolean;
  /** 模型自带的训练元数据；老模型（训练时还没写元数据）或文件缺失时为 null。 */
  meta: ModelTrainingMeta | null;
}

/**
 * 查某个彩种当前生效的模型状态。
 *
 * 纯本地文件读取，不查库 —— 页面每次渲染都能直接调。
 */
export function getModelStatus(gameCode: string): ModelStatus {
  const modelFile = modelPath(gameCode);
  const weightsFile = weightsPath(gameCode);
  const present = fs.existsSync(modelFile) && fs.existsSync(weightsFile);
  return {
    gameCode,
    present,
    meta: present ? readTrainingMeta(modelFile) : null,
  };
}
