// 模型产物的导出/导入包。
//
// 导出：把当前彩种的 model.json + weights.bin 打成 ZIP（附 model-info.json 便于人读），
//       管理员可下载后带到另一台服务器。
// 导入：解析本地训练产物 ZIP，校验后原子替换 data/models/<code>-model.json 与
//       <code>-weights.bin，下一次预测请求自动加载新模型。
//
// 设计要点：
// - 只接受根目录（或单层文件夹）下的 <code>-model.json / <code>-weights.bin，
//   拒绝路径穿越与嵌套过深的条目。
// - 校验 weightsManifest 与权重文件字节数是否匹配，避免把「模型 + 错误权重」写进正式目录。
// - 写入用临时文件 + rename，尽量保证推理端不会读到半截文件。

import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createZip, readZip } from '../backup/zip';
import { GAME_META } from '../predict/game-meta';
import { modelPath, weightsPath } from '../predict/model-paths';
import type { GameCode } from '../../../app/lib/games';

export type ModelBundleErrorCode =
  | 'invalid_zip'
  | 'missing_model'
  | 'missing_weights'
  | 'unknown_game'
  | 'invalid_model_json'
  | 'weights_size_mismatch'
  | 'install_failed';

export class ModelBundleError extends Error {
  constructor(public readonly code: ModelBundleErrorCode, message: string) {
    super(message);
    this.name = 'ModelBundleError';
  }
}

/** 单个权重文件上限：现有模型约 1MB，64MB 足够覆盖未来更大的网络。 */
const MAX_WEIGHTS_BYTES = 64 * 1024 * 1024;
/** model.json 上限：拓扑是纯文本，4MB 已经非常宽裕。 */
const MAX_MODEL_JSON_BYTES = 4 * 1024 * 1024;

interface WeightSpecLike {
  name: unknown;
  shape: unknown;
  dtype: unknown;
  quantization?: unknown;
}

const DTYPE_BYTES: Record<string, number> = {
  float32: 4,
  int32: 4,
  bool: 1,
  complex64: 8,
};

export interface ParsedModelBundle {
  gameCode: GameCode;
  /** 已把 weightsManifest 路径改写为 <code>-weights.bin 的 model.json 对象。 */
  modelJson: Record<string, unknown>;
  /** 改写后的 model.json 文本，可直接写盘。 */
  modelJsonText: string;
  weights: Buffer;
  modelBytes: number;
  weightsBytes: number;
}

export interface InstalledModel {
  gameCode: GameCode;
  modelPath: string;
  weightsPath: string;
  modelBytes: number;
  weightsBytes: number;
}

export interface BuildModelBundleInput {
  gameCode: GameCode;
  modelJsonText: string;
  weights: Buffer;
  exportedAt?: Date;
}

function isKnownGame(code: string): code is GameCode {
  return Object.prototype.hasOwnProperty.call(GAME_META, code);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** 取 ZIP 条目的文件名：允许根目录或单层文件夹，拒绝更深的嵌套。 */
function entryBaseName(entryName: string): string | null {
  const normalized = entryName.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((part) => part.length > 0);
  if (parts.length === 0 || parts.length > 2) return null;
  if (parts.some((part) => part === '.' || part === '..')) return null;
  const last = parts[parts.length - 1] ?? '';
  if (last.length === 0) return null;
  return last;
}

/** 把模型包写入 MODELS_DIR 同目录的临时文件，再原子替换目标文件。 */
function replaceFile(tempPath: string, targetPath: string): void {
  try {
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Windows 上目标文件可能被正在推理的进程短暂占用；先删后改名。
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      fs.rmSync(targetPath, { force: true });
      fs.renameSync(tempPath, targetPath);
      return;
    }
    throw error;
  }
}

/** 导出：把一个彩种的当前产物打包成 ZIP。 */
export function buildModelBundle(input: BuildModelBundleInput): Buffer {
  const exportedAt = input.exportedAt ?? new Date();
  const code = input.gameCode;
  if (!isKnownGame(code)) {
    throw new ModelBundleError('unknown_game', `未知彩种：${code}`);
  }

  const weights = input.weights;
  if (weights.length === 0) {
    throw new ModelBundleError('missing_weights', '权重文件为空');
  }
  if (weights.length > MAX_WEIGHTS_BYTES) {
    throw new ModelBundleError('missing_weights', `权重文件过大：${formatBytes(weights.length)}`);
  }
  if (input.modelJsonText.length > MAX_MODEL_JSON_BYTES) {
    throw new ModelBundleError('invalid_model_json', 'model.json 过大');
  }

  const info = {
    gameCode: code,
    exportedAt: exportedAt.toISOString(),
    modelBytes: input.modelJsonText.length,
    weightsBytes: weights.length,
  };

  return createZip(
    [
      { name: `${code}-model.json`, data: input.modelJsonText },
      { name: `${code}-weights.bin`, data: weights },
      { name: 'model-info.json', data: `${JSON.stringify(info, null, 2)}\n` },
    ],
    exportedAt,
  );
}

/** 从当前模型目录读取产物并打包；产物缺失时抛出 not_trained 以外的缺件错误。 */
export function exportModelBundle(gameCode: GameCode, now: Date = new Date()): Buffer {
  const modelFilePath = modelPath(gameCode);
  const weightsFilePath = weightsPath(gameCode);
  if (!fs.existsSync(modelFilePath)) {
    throw new ModelBundleError('missing_model', `模型文件不存在：${modelFilePath}`);
  }
  if (!fs.existsSync(weightsFilePath)) {
    throw new ModelBundleError('missing_weights', `权重文件不存在：${weightsFilePath}`);
  }
  return buildModelBundle({
    gameCode,
    modelJsonText: fs.readFileSync(modelFilePath, 'utf8'),
    weights: fs.readFileSync(weightsFilePath),
    exportedAt: now,
  });
}

function validateWeightSpecs(value: unknown): WeightSpecLike[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ModelBundleError('invalid_model_json', 'weightsManifest 缺少权重规格');
  }
  return value as WeightSpecLike[];
}

function expectedWeightBytes(specs: WeightSpecLike[]): number | null {
  let total = 0;
  for (const spec of specs) {
    if (!spec || typeof spec !== 'object') {
      throw new ModelBundleError('invalid_model_json', '权重规格格式不合法');
    }
    if (spec.quantization !== undefined) return null; // 量化权重的字节数无法直接按 dtype 推导
    if (typeof spec.dtype !== 'string') {
      throw new ModelBundleError('invalid_model_json', '权重规格缺少 dtype');
    }
    const bytesPerElement = DTYPE_BYTES[spec.dtype];
    if (bytesPerElement === undefined) {
      throw new ModelBundleError('invalid_model_json', `不支持的权重类型：${spec.dtype}`);
    }
    if (!Array.isArray(spec.shape) || spec.shape.some((dim) => !Number.isInteger(dim) || dim < 0)) {
      throw new ModelBundleError('invalid_model_json', '权重规格 shape 不合法');
    }
    const count = spec.shape.reduce((acc: number, dim) => acc * (dim as number), 1);
    total += count * bytesPerElement;
  }
  return total;
}

/** 导入：解析 ZIP，校验彩种、manifest 与权重大小。 */
export function parseModelBundle(buffer: Buffer): ParsedModelBundle {
  if (buffer.length === 0) {
    throw new ModelBundleError('invalid_zip', '模型包为空');
  }

  let entries;
  try {
    entries = readZip(buffer);
  } catch (error) {
    throw new ModelBundleError(
      'invalid_zip',
      `模型包不是有效的 ZIP：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    const baseName = entryBaseName(entry.name);
    if (!baseName) continue;
    if (files.has(baseName)) {
      throw new ModelBundleError('invalid_zip', `模型包内有重名文件：${baseName}`);
    }
    files.set(baseName, entry.data);
  }

  const modelMatches = Array.from(files.keys()).filter((name) => name.endsWith('-model.json'));
  if (modelMatches.length === 0) {
    throw new ModelBundleError('missing_model', '模型包内找不到 <彩种>-model.json');
  }
  if (modelMatches.length > 1) {
    throw new ModelBundleError('invalid_zip', '模型包内包含多个 model.json，无法确定彩种');
  }

  const modelFileName = modelMatches[0]!;
  const gameCode = modelFileName.slice(0, -'-model.json'.length);
  if (!isKnownGame(gameCode)) {
    throw new ModelBundleError('unknown_game', `模型包彩种不受支持：${gameCode}`);
  }

  const modelData = files.get(modelFileName)!;
  if (modelData.length > MAX_MODEL_JSON_BYTES) {
    throw new ModelBundleError('invalid_model_json', 'model.json 过大');
  }

  let modelJson: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(modelData.toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('model.json 顶层不是对象');
    }
    modelJson = parsed as Record<string, unknown>;
  } catch (error) {
    throw new ModelBundleError(
      'invalid_model_json',
      `model.json 解析失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (typeof modelJson.modelTopology !== 'object' || modelJson.modelTopology === null) {
    throw new ModelBundleError('invalid_model_json', 'model.json 缺少 modelTopology');
  }

  const manifest = modelJson.weightsManifest;
  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new ModelBundleError('invalid_model_json', 'model.json 缺少 weightsManifest');
  }

  const specs: WeightSpecLike[] = [];
  for (const group of manifest as Array<Record<string, unknown>>) {
    if (!group || typeof group !== 'object') {
      throw new ModelBundleError('invalid_model_json', 'weightsManifest 结构不合法');
    }
    specs.push(...validateWeightSpecs(group.weights));
  }

  const canonicalWeightsName = `${gameCode}-weights.bin`;
  const weightsCandidates = [
    canonicalWeightsName,
    ...Array.from(files.keys()).filter((name) => name.endsWith('.bin')),
  ];
  const weightsFileName = weightsCandidates.find((name) => files.has(name));
  if (!weightsFileName) {
    throw new ModelBundleError('missing_weights', `模型包内找不到 ${canonicalWeightsName}`);
  }
  const weights = files.get(weightsFileName)!;
  if (weights.length === 0) {
    throw new ModelBundleError('missing_weights', '权重文件为空');
  }
  if (weights.length > MAX_WEIGHTS_BYTES) {
    throw new ModelBundleError('missing_weights', `权重文件过大：${formatBytes(weights.length)}`);
  }

  const expectedBytes = expectedWeightBytes(specs);
  if (expectedBytes !== null && expectedBytes !== weights.length) {
    throw new ModelBundleError(
      'weights_size_mismatch',
      `权重大小与 model.json 不匹配：期望 ${formatBytes(expectedBytes)}，实际 ${formatBytes(weights.length)}`,
    );
  }

  for (const group of manifest as Array<Record<string, unknown>>) {
    group.paths = [canonicalWeightsName];
  }

  return {
    gameCode,
    modelJson,
    modelJsonText: JSON.stringify(modelJson),
    weights,
    modelBytes: modelData.length,
    weightsBytes: weights.length,
  };
}

export interface InstallTarget {
  modelPath: string;
  weightsPath: string;
}

export function defaultTarget(gameCode: GameCode): InstallTarget {
  return { modelPath: modelPath(gameCode), weightsPath: weightsPath(gameCode) };
}

function readIfExists(filePath: string): Buffer | null {
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath);
}

/** 安装失败时尽量把旧文件写回，避免留下「新权重 + 旧拓扑」。 */
function restoreFile(targetPath: string, previous: Buffer | null): void {
  try {
    if (previous === null) {
      fs.rmSync(targetPath, { force: true });
    } else {
      fs.writeFileSync(targetPath, previous);
    }
  } catch (restoreError) {
    console.error(`[model-bundle] 回滚 ${targetPath} 失败：`, restoreError);
  }
}

/** 写入正式模型目录；先权重、后 model.json，最后一步才切换推理端读到的拓扑。 */
export function installModelBundle(
  bundle: ParsedModelBundle,
  target: InstallTarget = defaultTarget(bundle.gameCode),
): InstalledModel {
  const weightsDir = path.dirname(target.weightsPath);
  const modelDir = path.dirname(target.modelPath);
  const base = `${bundle.gameCode}-${randomUUID()}`;
  const tempWeights = path.join(weightsDir, `.tmp-import-${base}.bin`);
  const tempModel = path.join(modelDir, `.tmp-import-${base}.json`);
  const previousWeights = readIfExists(target.weightsPath);
  const previousModel = readIfExists(target.modelPath);

  try {
    fs.mkdirSync(weightsDir, { recursive: true });
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(tempWeights, bundle.weights);
    fs.writeFileSync(tempModel, bundle.modelJsonText, 'utf8');

    replaceFile(tempWeights, target.weightsPath);
    replaceFile(tempModel, target.modelPath);
  } catch (error) {
    fs.rmSync(tempWeights, { force: true });
    fs.rmSync(tempModel, { force: true });
    restoreFile(target.weightsPath, previousWeights);
    restoreFile(target.modelPath, previousModel);
    if (error instanceof ModelBundleError) throw error;
    throw new ModelBundleError(
      'install_failed',
      `写入模型文件失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    gameCode: bundle.gameCode,
    modelPath: target.modelPath,
    weightsPath: target.weightsPath,
    modelBytes: bundle.modelJsonText.length,
    weightsBytes: bundle.weights.length,
  };
}
