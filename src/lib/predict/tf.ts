// TensorFlow.js 运行时加载与模型产物读写。
//
// 训练和推理都优先用 tfjs-node（原生 C++ 后端，速度是纯 JS 的一个数量级以上）。
// 但 tfjs-node 依赖平台预编译 binding：例如 Node 25 + Windows 在官方 bucket 上
// 没有可用的 CPU 预编译包，安装会失败。这种情况下退回纯 JS 的 @tensorflow/tfjs，
// 功能完全一致，只是训练与推理明显变慢。
//
// 纯 JS 后端没有 file:// 的 save/load handler，因此这里自己实现：
// 保存 → model.json + weights.bin（结构与 tfjs-node 产物一致）
// 加载 → 读 model.json + weights.bin，按 weightsManifest 拼接权重。

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LayersModel } from '@tensorflow/tfjs';
import { toFileUrl } from './model-paths';

export type TfModule = typeof import('@tensorflow/tfjs');

export interface TfRuntime {
  tf: TfModule;
  /** 是否用上了 tfjs-node 原生后端。 */
  native: boolean;
}

/** tfjs 保存的权重文件名；训练脚本随后会改写成 <gameCode>-weights.bin。 */
const TEMP_WEIGHTS_FILE = 'weights.bin';

let runtimePromise: Promise<TfRuntime> | null = null;

/**
 * 加载 TensorFlow.js 运行时（进程内只加载一次）。
 *
 * 先尝试 tfjs-node 以选中原生后端；失败则退回纯 JS 后端。
 */
export function loadTf(): Promise<TfRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async (): Promise<TfRuntime> => {
      try {
        await import('@tensorflow/tfjs-node');
        const tf = await import('@tensorflow/tfjs');
        return { tf, native: true };
      } catch (error) {
        console.warn(
          '[tf] tfjs-node 不可用，退回纯 JS 后端（功能一致，但训练/推理会明显变慢）：',
          error instanceof Error ? error.message : String(error),
        );
        const tf = await import('@tensorflow/tfjs');
        return { tf, native: false };
      }
    })().catch((error: unknown) => {
      // 失败不缓存，下一次调用可以重试（例如依赖刚被修复）。
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}

interface WeightSpecLike {
  name: string;
  shape: number[];
  dtype: 'float32' | 'int32' | 'bool' | 'string' | 'complex64';
}

interface ParsedModelJson {
  modelTopology?: Record<string, unknown>;
  format?: string;
  generatedBy?: string;
  convertedBy?: string | null;
  weightsManifest?: Array<{ paths?: string[]; weights?: WeightSpecLike[] }>;
}

/** 把 tfjs 的权重数据（单个 ArrayBuffer 或分片数组）转成 Buffer。 */
function weightDataToBuffer(data: unknown): Buffer {
  if (data === null || data === undefined) {
    throw new Error('模型权重为空，无法保存');
  }
  if (Array.isArray(data)) {
    const parts: Buffer[] = [];
    for (const part of data) {
      if (part instanceof ArrayBuffer) parts.push(Buffer.from(part));
      else if (ArrayBuffer.isView(part as ArrayBufferView)) parts.push(Buffer.from(part as ArrayBufferView as Uint8Array));
      else throw new Error('模型权重分片类型不受支持');
    }
    return Buffer.concat(parts);
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data as ArrayBufferView)) return Buffer.from(data as ArrayBufferView as Uint8Array);
  throw new Error('模型权重类型不受支持');
}

/**
 * 把模型保存到目录：生成 model.json + weights.bin。
 *
 * 原生后端直接用 file:// handler；纯 JS 后端用自定义 save handler 写同样的文件布局。
 */
export async function saveModelToDir(model: LayersModel, dir: string): Promise<void> {
  const { tf, native } = await loadTf();
  fs.mkdirSync(dir, { recursive: true });

  if (native) {
    await model.save(toFileUrl(dir));
    return;
  }

  await model.save({
    save: async (artifacts) => {
      const weightSpecs = artifacts.weightSpecs;
      if (!weightSpecs || weightSpecs.length === 0) {
        throw new Error('模型没有权重规格，无法保存');
      }
      if (!artifacts.modelTopology) {
        throw new Error('模型缺少 modelTopology，无法保存');
      }

      const modelJson = {
        modelTopology: artifacts.modelTopology,
        format: artifacts.format,
        generatedBy: artifacts.generatedBy,
        convertedBy: artifacts.convertedBy,
        trainingConfig: artifacts.trainingConfig,
        weightsManifest: [{ paths: [TEMP_WEIGHTS_FILE], weights: weightSpecs }],
      };
      fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify(modelJson), 'utf8');
      fs.writeFileSync(path.join(dir, TEMP_WEIGHTS_FILE), weightDataToBuffer(artifacts.weightData));
      return { modelArtifactsInfo: { dateSaved: new Date(), modelTopologyType: 'JSON' } };
    },
  });
}

function readModelJson(filePath: string): ParsedModelJson {
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (typeof raw !== 'object' || raw === null) {
    throw new Error(`模型文件格式不合法：${filePath}`);
  }
  return raw as ParsedModelJson;
}

/**
 * 从 model.json 路径加载模型。
 *
 * 原生后端用 tfjs-node 的 file:// handler；纯 JS 后端按 weightsManifest
 * 读取权重文件并拼接成一个 ArrayBuffer 交给 tfjs。
 */
export async function loadLayersModelFromFile(modelFilePath: string): Promise<LayersModel> {
  const { tf, native } = await loadTf();
  if (native) {
    return tf.loadLayersModel(toFileUrl(modelFilePath));
  }

  const modelJson = readModelJson(modelFilePath);
  if (!modelJson.modelTopology) {
    throw new Error(`模型文件缺少 modelTopology：${modelFilePath}`);
  }

  const modelDir = path.dirname(modelFilePath);
  const groups = modelJson.weightsManifest ?? [];
  const weightSpecs: WeightSpecLike[] = [];
  const weightChunks: Buffer[] = [];
  for (const group of groups) {
    const groupPaths = group.paths ?? [];
    for (const relativePath of groupPaths) {
      weightChunks.push(fs.readFileSync(path.resolve(modelDir, relativePath)));
    }
    for (const spec of group.weights ?? []) weightSpecs.push(spec);
  }
  if (weightChunks.length === 0) {
    throw new Error(`模型文件缺少权重文件：${modelFilePath}`);
  }

  const merged = Buffer.concat(weightChunks);
  // tfjs 要的是纯 ArrayBuffer：去掉 Buffer 可能带的 byteOffset/池化外层。
  const weightData = merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength);

  return tf.loadLayersModel({
    load: async () => ({
      modelTopology: modelJson.modelTopology,
      weightSpecs,
      weightData,
      format: modelJson.format,
      generatedBy: modelJson.generatedBy,
      convertedBy: modelJson.convertedBy,
    }),
  });
}
