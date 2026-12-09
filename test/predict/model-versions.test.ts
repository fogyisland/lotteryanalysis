// test/predict/model-versions.test.ts
//
// 模型版本保留策略：只留最近 N 个。
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, afterAll } from 'vitest';
import {
  MAX_MODEL_VERSIONS,
  listUsableModels,
  makeVersion,
  pruneModelVersions,
  versionTimestamp,
} from '../../src/lib/predict/model-versions';
import { MODELS_HISTORY_DIR } from '../../src/lib/predict/model-paths';

// 用一个不存在的彩种代码做实验，不碰真实彩种的模型目录。
const TEST_GAME = 'zz-version-test';
const testHistoryDir = path.join(MODELS_HISTORY_DIR, TEST_GAME);

afterAll(() => {
  fs.rmSync(testHistoryDir, { recursive: true, force: true });
});

function writeFakeVersion(version: string): void {
  fs.mkdirSync(testHistoryDir, { recursive: true });
  fs.writeFileSync(path.join(testHistoryDir, `${version}-model.json`), '{}', 'utf8');
  fs.writeFileSync(path.join(testHistoryDir, `${version}-weights.bin`), 'x', 'utf8');
}

describe('版本命名', () => {
  it('带时间戳前缀，按名字就能排序', () => {
    const v = makeVersion('job-1', new Date('2026-12-09T21:25:30'));
    expect(v.startsWith('20261209-212530')).toBe(true);
    expect(v.endsWith('job-1')).toBe(true);
    expect(versionTimestamp(v)).toBe('20261209-212530');
  });

  it('没有 jobId 时也能生成唯一名字', () => {
    const v = makeVersion(null, new Date('2026-12-09T21:25:30'));
    expect(v).toBe('20261209-212530-manual');
  });
});

describe('保留策略', () => {
  it('超出保留数量时删掉最旧的', () => {
    fs.rmSync(testHistoryDir, { recursive: true, force: true });
    // 版本名按时间递增 → 写入顺序即时间顺序
    const versions = Array.from(
      { length: 12 },
      (_, i) => `2026${String(12).padStart(2, '0')}${String(i + 1).padStart(2, '0')}-000000-j${i}`,
    );
    for (const v of versions) writeFakeVersion(v);

    const removed = pruneModelVersions(TEST_GAME, 10);
    expect(removed).toHaveLength(2);
    expect(removed).toEqual(['20261201-000000-j0', '20261202-000000-j1']);

    const left = fs.readdirSync(testHistoryDir).filter((n) => n.endsWith('-model.json'));
    expect(left).toHaveLength(10);
    expect(left).toContain('20261212-000000-j11-model.json');
  });

  it('没超量时不动任何文件', () => {
    fs.rmSync(testHistoryDir, { recursive: true, force: true });
    for (let i = 0; i < 3; i++) {
      writeFakeVersion(`202612${String(i + 1).padStart(2, '0')}-000000-k${i}`);
    }
    expect(pruneModelVersions(TEST_GAME, 10)).toEqual([]);
    expect(fs.readdirSync(testHistoryDir).filter((n) => n.endsWith('-model.json'))).toHaveLength(3);
  });

  it('默认保留 10 个', () => {
    expect(MAX_MODEL_VERSIONS).toBe(10);
  });
});

describe('可用模型列表', () => {
  it('列出历史版本（新的在前）', () => {
    fs.rmSync(testHistoryDir, { recursive: true, force: true });
    writeFakeVersion('20261201-000000-a');
    writeFakeVersion('20261203-000000-c');
    writeFakeVersion('20261202-000000-b');
    const models = listUsableModels(TEST_GAME);
    // 没有当前模型 → 只有历史版本
    expect(models).toHaveLength(3);
    expect(models[0]!.version).toBe('20261203-000000-c');
    expect(models[0]!.isCurrent).toBe(false);
  });
});
