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
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { LayersModel } from '@tensorflow/tfjs';
import { toFileUrl } from './model-paths';
import type { ModelTrainingMeta } from './types';

export type TfModule = typeof import('@tensorflow/tfjs');

export interface TfRuntime {
  tf: TfModule;
  /** 是否用上了 tfjs-node 原生后端。 */
  native: boolean;
  /**
   * 原生后端**为什么**没用上（null = 用上了）。
   *
   * 「装了 tfjs-node」≠「原生后端能用」：包在但 binding 起不来（国内服务器
   * 下载不到 libtensorflow、Node ABI 不匹配）时，loadTf 会退回纯 JS。
   * 把原因带出来，训练拒绝时才能说清楚「是没装，还是装了用不了」。
   */
  nativeError: string | null;
}

/** tfjs 保存的权重文件名；训练脚本随后会改写成 <gameCode>-weights.bin。 */
const TEMP_WEIGHTS_FILE = 'weights.bin';

let runtimePromise: Promise<TfRuntime> | null = null;

/**
 * 给 Node 内置 util 补一个 tfjs-core 风格的 isNullOrUndefined。
 *
 * 为什么需要：@tensorflow/tfjs-node 4.20–4.23 的**发布产物**有一处打包 bug ——
 * 它的 nodejs_kernel_backend.js 把 tfjs-core 的 util 误当成了 Node 内置的 util：
 *
 *     var util_1 = require("util");            // ← 本该是 tfjs-core 的 util
 *     if ((0, util_1.isNullOrUndefined)(x))    // ← 内置 util 里没这个函数
 *
 * 于是凡是走 createTensorsTypeOpAttr 的算子（Reshape / eye 等）一调用就
 * TypeError。实测：tf.zeros / tf.randomUniform 能用，tf.eye / tf.mul 直接崩 ——
 * 「加载成功、看起来正常，一到训练就炸」。而正交初始化正好要用 eye。
 *
 * 这个函数在 tfjs-core 里就是 `v === null || v === undefined`，补上即可让原生
 * 后端正常工作（快一个数量级）。只在缺失时补，且只影响当前进程。
 */
export function patchNodeUtil(): void {
  try {
    // 内置模块没有 ESM 命名空间可写，要拿到可变的 exports 对象只能用 CJS require。
    // 基路径随便给一个绝对路径即可（'util' 是内置模块，不走相对解析）。
    const nodeRequire = createRequire(path.join(process.cwd(), 'noop.js'));
    const nodeUtil = nodeRequire('util') as { isNullOrUndefined?: (value: unknown) => boolean };
    if (typeof nodeUtil.isNullOrUndefined !== 'function') {
      nodeUtil.isNullOrUndefined = (value: unknown) => value === null || value === undefined;
    }
  } catch (error) {
    // 补不上不算致命：下面的探针会兜住，退回纯 JS 后端。
    console.warn('[tf] 无法修补 Node util（将退回纯 JS 后端）：', error);
  }
}

/**
 * tfjs-node 注册原生后端用的名字是 'tensorflow'（不是 'nodejs' —— 那只是包名）。
 * 两个都认：不同版本、以及万一有人在别处改过注册名。
 */
const NATIVE_BACKEND_NAMES = new Set(['tensorflow', 'nodejs']);

/**
 * 探针：原生后端到底能不能真的算。
 *
 * 「加载成功」不等于「能用」—— 上面那个打包 bug 就是加载成功、算子报错。
 * 这里直接跑训练要用的 eye(2)（正交初始化会走 Reshape → createTensorsTypeOpAttr），
 * 跑不通就说明原生后端不可用，调用方应当退回纯 JS 后端。
 */
export function probeNativeBackend(tf: TfModule): void {
  const backend = typeof tf.getBackend === 'function' ? tf.getBackend() : 'unknown';
  if (!NATIVE_BACKEND_NAMES.has(backend)) {
    throw new Error(`原生后端未生效（当前后端 ${backend}）`);
  }
  const probe = tf.eye(2);
  probe.dispose();
}

/**
 * 强制使用纯 JS 后端的环境变量。
 *
 * 常量本体在 src/lib/predict/backend-env.ts（那边不含 node 依赖，客户端组件
 * 也能 import ✓）—— 本文件重新导出，保持既有引用路径可用。
 */
import { FORCE_PURE_JS_ENV } from './backend-env';
export { FORCE_PURE_JS_ENV };

/**
 * 原生后端（@tensorflow/tfjs-node）**装没装**。
 *
 * 只做「文件在不在」的检查 —— 不加载它（加载要几百 MB 内存 + 几百毫秒，
 * 而这个函数是在页面渲染时调用的）。
 *
 * ⚠ **不能写 `require.resolve('@tensorflow/tfjs-node')`**：
 *   · 打包器会试图解析这个可选包 → build 时报「Module not found」警告；
 *   · Next 的服务端 bundle 里也没有 require。
 * 所以直接看 node_modules 里的文件在不在（路径是拼出来的，打包器不会去解析 ✓）。
 *
 * 「装了」≠「能用」：装了但 binding 起不来时，训练脚本会自己退回纯 JS
 * （见 loadTf 的 catch），并把原因写进日志 ✓。
 */
export function nativeBackendInstalled(): boolean {
  try {
    return existsSync(join(
      process.cwd(), 'node_modules', '@tensorflow', 'tfjs-node', 'package.json',
    ));
  } catch {
    return false;
  }
}

/**
 * 加载 TensorFlow.js 运行时（进程内只加载一次）。
 *
 * 先尝试 tfjs-node 以选中原生后端；失败则退回纯 JS 后端。
 *
 * 设了 `LOTTERY_FORCE_PURE_JS=1` 就**跳过**原生后端（原生在这台机器上不稳时用）。
 */
export function loadTf(): Promise<TfRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async (): Promise<TfRuntime> => {
      const forcePureJs = process.env[FORCE_PURE_JS_ENV] === '1';
      if (forcePureJs) {
        console.log(
          `[tf] ${FORCE_PURE_JS_ENV}=1 —— 强制使用纯 JS 后端（跳过原生后端）`,
        );
        const tf = await import('@tensorflow/tfjs');
        return {
          tf,
          native: false,
          nativeError: `${FORCE_PURE_JS_ENV}=1（配置里强制使用纯 JS 后端）`,
        };
      }
      try {
        // 先补 util 再加载：tfjs-node 的发布产物依赖它（见 patchNodeUtil 注释）。
        patchNodeUtil();
        // turbopackOptional：**这个包可能压根没装**（默认部署就是纯 JS 后端，
        // @tensorflow/tfjs-node 不在依赖里 —— 想换回原生后端时手动
        // `npm i @tensorflow/tfjs-node --no-save` 即可）。
        // 没有这个标记，Turbopack 会在 build 时报
        // 「Module not found: Can't resolve '@tensorflow/tfjs-node'」；
        // 有了它，build 不再警告，运行时找不到则照常抛（被上面的 catch 接住）。
        await import(/* turbopackOptional: true */ '@tensorflow/tfjs-node');
        const tf = await import('@tensorflow/tfjs');
        // 加载成功不代表能用，必须真跑一个算子（见 probeNativeBackend 注释）。
        probeNativeBackend(tf);
        return { tf, native: true, nativeError: null };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const missingModule = /Cannot find package|Cannot find module|ERR_MODULE_NOT_FOUND/.test(message);
        let nativeError = message;
        // 「压根没装」是**正常状态**（纯 JS 部署），「装了但原生后端起不来」才是问题。
        // 分开说：前者用 log 一句话带过，别每次启动都甩一段警告。
        // 还有一种容易踩的情况：包是在 `npm run build` **之后**才装的 ——
        // Turbopack 在 build 时就把可选 import 编成了固定的
        // `Cannot find module '@tensorflow/tfjs-node'` 占位模块，
        // 于是文件检测看到包在（installed=true），运行时却永远找不到，
        // 必须重新 build 才生效。
        if (missingModule && nativeBackendInstalled()) {
          nativeError = `${message} —— 包已安装在 node_modules，但当前 .next 构建产物是在未安装时生成的；请重新执行 npm run build 后重启应用`;
          console.warn('[tf] tfjs-node 加载失败：', nativeError);
        } else if (missingModule) {
          console.log(
            '[tf] 未安装 @tensorflow/tfjs-node —— 使用纯 JS 后端'
            + '（功能一致：训练慢 3 倍，但单次推理快 5.6 倍；且依赖树里少 390 MB 与一批安装期漏洞）',
          );
        } else {
          console.warn(
            '[tf] tfjs-node 不可用，退回纯 JS 后端（功能一致，但训练/推理会明显变慢）：',
            message,
          );
        }
        const tf = await import('@tensorflow/tfjs');
        return { tf, native: false, nativeError };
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
 * 把训练元数据写进 model.json 原文。
 *
 * 纯函数（不碰文件系统），方便单测。返回新的 JSON 字符串。
 * 解析失败时原样返回 —— 宁可少一段元数据，也不能把模型文件写坏。
 */
export function withTrainingMeta(modelJsonRaw: string, meta: ModelTrainingMeta): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(modelJsonRaw);
  } catch {
    return modelJsonRaw;
  }
  if (typeof parsed !== 'object' || parsed === null) return modelJsonRaw;
  return JSON.stringify({ ...(parsed as Record<string, unknown>), trainingMeta: meta });
}

/**
 * 从 model.json 原文里读训练元数据；没有或格式不对时返回 null。
 *
 * 老模型（训练时还没写元数据）没有这个字段 —— 读不到就当「不知道出处」，
 * 不能因此让模型加载失败。
 */
export function parseTrainingMeta(modelJsonRaw: string): ModelTrainingMeta | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(modelJsonRaw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const meta = (parsed as { trainingMeta?: unknown }).trainingMeta;
  if (typeof meta !== 'object' || meta === null) return null;

  const record = meta as Record<string, unknown>;
  const str = (key: string): string | null =>
    typeof record[key] === 'string' ? (record[key] as string) : null;
  const num = (key: string): number | null =>
    typeof record[key] === 'number' && Number.isFinite(record[key]) ? (record[key] as number) : null;

  const gameCode = str('gameCode');
  const version = str('version');
  const trainedAt = str('trainedAt');
  const epochs = num('epochs');
  const batchSize = num('batchSize');
  // 必填字段缺一不可：宁可返回 null，也不要拼出一个半残的「出处」。
  if (!gameCode || !version || !trainedAt || epochs === null || batchSize === null) return null;

  const arch = record.arch === 'positional' ? 'positional' : record.arch === 'bag' ? 'bag' : undefined;
  const zone = record.zone === 'special' ? 'special' : record.zone === 'main' ? 'main' : undefined;
  const positions = num('positions');

  return {
    gameCode,
    version,
    trainedAt,
    epochs,
    batchSize,
    finalLoss: num('finalLoss'),
    dataSnapshot: str('dataSnapshot'),
    trainDraws: num('trainDraws'),
    ...(arch ? { arch } : {}),
    ...(positions !== null && positions > 0 ? { positions } : {}),
    ...(num('valLoss') !== null ? { valLoss: num('valLoss')! } : {}),
    ...(zone ? { zone } : {}),
  };
}

/** 从模型文件里读训练元数据；文件不存在或读不到时返回 null。 */
export function readTrainingMeta(modelFilePath: string): ModelTrainingMeta | null {
  try {
    if (!fs.existsSync(modelFilePath)) return null;
    return parseTrainingMeta(fs.readFileSync(modelFilePath, 'utf8'));
  } catch {
    return null;
  }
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
