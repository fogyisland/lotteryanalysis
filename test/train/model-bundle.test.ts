import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createZip, readZip } from '../../src/lib/backup/zip';
import {
  buildModelBundle,
  installModelBundle,
  ModelBundleError,
  parseModelBundle,
} from '../../src/lib/train/model-bundle';

const WEIGHTS = Buffer.from(new Float32Array([1, 2, 3, 4]).buffer);

function makeModelJson(weightsName = 'weights.bin', extraSpecs: unknown[] = []): string {
  return JSON.stringify({
    modelTopology: { class_name: 'Sequential', config: {} },
    weightsManifest: [
      {
        paths: [weightsName],
        weights: [
          { name: 'dense/kernel', shape: [2, 2], dtype: 'float32' },
          ...extraSpecs,
        ],
      },
    ],
  });
}

function makeZip(entries: Array<{ name: string; data: Buffer | string }>): Buffer {
  return createZip(entries.map((entry) => ({
    name: entry.name,
    data: typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data,
  })));
}

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lottery-model-bundle-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('模型包导出', () => {
  it('buildModelBundle 打出 model / weights / info 三个条目', () => {
    const zip = buildModelBundle({
      gameCode: 'ssq',
      modelJsonText: makeModelJson(),
      weights: WEIGHTS,
      exportedAt: new Date('2026-12-09T10:00:00Z'),
    });

    const entries = readZip(zip);
    expect(entries.map((entry) => entry.name).sort()).toEqual([
      'model-info.json',
      'ssq-model.json',
      'ssq-weights.bin',
    ]);
    const info = JSON.parse(entries.find((entry) => entry.name === 'model-info.json')!.data.toString('utf8'));
    expect(info.gameCode).toBe('ssq');
    expect(info.weightsBytes).toBe(WEIGHTS.length);
  });

  it('空权重文件拒绝打包', () => {
    try {
      buildModelBundle({ gameCode: 'ssq', modelJsonText: makeModelJson(), weights: Buffer.alloc(0) });
      expect.unreachable('应当抛出 missing_weights');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelBundleError);
      expect((error as ModelBundleError).code).toBe('missing_weights');
    }
  });

  it('特别号区打包使用 -special 产物名，并在 info 里标注分区', () => {
    const zip = buildModelBundle({
      gameCode: 'ssq',
      zone: 'special',
      modelJsonText: makeModelJson(),
      weights: WEIGHTS,
      exportedAt: new Date('2026-12-09T10:00:00Z'),
    });

    const entries = readZip(zip);
    expect(entries.map((entry) => entry.name).sort()).toEqual([
      'model-info.json',
      'ssq-special-model.json',
      'ssq-special-weights.bin',
    ]);
    const info = JSON.parse(entries.find((entry) => entry.name === 'model-info.json')!.data.toString('utf8'));
    expect(info.zone).toBe('special');
  });
});

describe('模型包解析', () => {
  it('解析 ZIP 并改写 weightsManifest 为规范权重文件名', () => {
    const zip = makeZip([
      { name: 'ssq-model.json', data: makeModelJson() },
      { name: 'ssq-weights.bin', data: WEIGHTS },
    ]);

    const bundle = parseModelBundle(zip);
    expect(bundle.gameCode).toBe('ssq');
    expect(bundle.zone).toBe('main');
    expect(bundle.weights.length).toBe(WEIGHTS.length);
    expect(bundle.modelJsonText.length).toBeGreaterThan(0);

    const manifest = (bundle.modelJson.weightsManifest as Array<{ paths: string[] }>)[0]!;
    expect(manifest.paths).toEqual(['ssq-weights.bin']);
  });

  it('特别号区的包按 -special 文件名识别分区', () => {
    const zip = makeZip([
      { name: 'ssq-special-model.json', data: makeModelJson() },
      { name: 'ssq-special-weights.bin', data: WEIGHTS },
    ]);

    const bundle = parseModelBundle(zip);
    expect(bundle.zone).toBe('special');
    expect(bundle.gameCode).toBe('ssq');
    const manifest = (bundle.modelJson.weightsManifest as Array<{ paths: string[] }>)[0]!;
    expect(manifest.paths).toEqual(['ssq-special-weights.bin']);
  });

  it('允许单层文件夹包裹，忽略更深的嵌套', () => {
    const zip = makeZip([
      { name: 'models/ssq-model.json', data: makeModelJson() },
      { name: 'models/ssq-weights.bin', data: WEIGHTS },
    ]);
    expect(parseModelBundle(zip).gameCode).toBe('ssq');

    const nested = makeZip([
      { name: 'a/b/ssq-model.json', data: makeModelJson() },
      { name: 'a/b/ssq-weights.bin', data: WEIGHTS },
    ]);
    expect(() => parseModelBundle(nested)).toThrow(ModelBundleError);
  });

  it('权重大小与 manifest 不一致时拒绝', () => {
    const zip = makeZip([
      { name: 'ssq-model.json', data: makeModelJson() },
      { name: 'ssq-weights.bin', data: Buffer.from([1, 2, 3]) },
    ]);

    try {
      parseModelBundle(zip);
      expect.unreachable('应当抛出 weights_size_mismatch');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelBundleError);
      expect((error as ModelBundleError).code).toBe('weights_size_mismatch');
    }
  });

  it('未知彩种拒绝导入', () => {
    const zip = makeZip([
      { name: 'foo-model.json', data: makeModelJson() },
      { name: 'foo-weights.bin', data: WEIGHTS },
    ]);

    try {
      parseModelBundle(zip);
      expect.unreachable('应当抛出 unknown_game');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelBundleError);
      expect((error as ModelBundleError).code).toBe('unknown_game');
    }
  });

  it('缺少 model.json 或权重文件时给出明确错误', () => {
    const onlyWeights = makeZip([{ name: 'ssq-weights.bin', data: WEIGHTS }]);
    expect(() => parseModelBundle(onlyWeights)).toThrow(/model\.json/);

    const onlyModel = makeZip([{ name: 'ssq-model.json', data: makeModelJson() }]);
    expect(() => parseModelBundle(onlyModel)).toThrow(/weights\.bin/);
  });

  it('非 ZIP 内容拒绝', () => {
    try {
      parseModelBundle(Buffer.from('not a zip'));
      expect.unreachable('应当抛出 invalid_zip');
    } catch (error) {
      expect(error).toBeInstanceOf(ModelBundleError);
      expect((error as ModelBundleError).code).toBe('invalid_zip');
    }
  });
});

describe('模型安装', () => {
  it('写入自定义目录，并保留规范化权重路径', () => {
    const dir = tempDir();
    const target = {
      modelPath: path.join(dir, 'ssq-model.json'),
      weightsPath: path.join(dir, 'ssq-weights.bin'),
    };

    const bundle = parseModelBundle(makeZip([
      { name: 'ssq-model.json', data: makeModelJson('weights.bin') },
      { name: 'ssq-weights.bin', data: WEIGHTS },
    ]));

    const installed = installModelBundle(bundle, target);
    expect(installed.gameCode).toBe('ssq');
    expect(installed.modelBytes).toBe(bundle.modelJsonText.length);
    expect(installed.weightsBytes).toBe(WEIGHTS.length);

    expect(fs.readFileSync(target.weightsPath)).toEqual(WEIGHTS);
    const saved = JSON.parse(fs.readFileSync(target.modelPath, 'utf8'));
    expect(saved.weightsManifest[0].paths).toEqual(['ssq-weights.bin']);
    expect(fs.readdirSync(dir).some((name) => name.startsWith('.tmp-import-'))).toBe(false);
  });
});
