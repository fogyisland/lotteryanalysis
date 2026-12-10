// test/predict/tf-backend.test.ts
//
// 原生后端的「加载成功 ≠ 能用」问题。
//
// @tensorflow/tfjs-node 4.20–4.23 的发布产物把 tfjs-core 的 util 误当成 Node
// 内置 util，导致凡是走 createTensorsTypeOpAttr 的算子（Reshape / eye）一调用
// 就 TypeError —— 加载成功、看起来正常，一到训练就炸。
//
// 所以加载流程是：补 util → 加载 → 探针真跑一个算子 → 不行就退回纯 JS。
import { describe, it, expect } from 'vitest';
import { probeNativeBackend, patchNodeUtil } from '../../src/lib/predict/tf';
import type { TfModule } from '../../src/lib/predict/tf';

function fakeTf(overrides: Partial<Record<string, unknown>> = {}): TfModule {
  return {
    // tfjs-node 注册原生后端用的名字是 'tensorflow'（不是 'nodejs'）。
    getBackend: () => 'tensorflow',
    eye: () => ({ dispose: () => {} }),
    ...overrides,
  } as unknown as TfModule;
}

describe('原生后端探针', () => {
  it('后端是 tensorflow 且 eye 能跑 → 通过', () => {
    expect(() => probeNativeBackend(fakeTf())).not.toThrow();
  });

  it('后端名是 nodejs 也认（兼容不同版本注册名）', () => {
    expect(() => probeNativeBackend(fakeTf({ getBackend: () => 'nodejs' }))).not.toThrow();
  });

  it('eye 抛错（就是 tfjs-node 那个打包 bug）→ 探针必须抛出来', () => {
    const broken = fakeTf({
      eye: () => {
        throw new TypeError('(0 , util_1.isNullOrUndefined) is not a function');
      },
    });
    expect(() => probeNativeBackend(broken)).toThrow(/isNullOrUndefined/);
  });

  it('后端不是 nodejs（原生没生效）→ 探针必须抛出来', () => {
    const cpuOnly = fakeTf({ getBackend: () => 'cpu' });
    expect(() => probeNativeBackend(cpuOnly)).toThrow(/原生后端未生效/);
  });
});

describe('Node util 补丁', () => {
  it('补完之后 util.isNullOrUndefined 可用', async () => {
    patchNodeUtil();
    const { createRequire } = await import('node:module');
    const nodeUtil = createRequire(`${process.cwd()}/noop.js`)('util') as {
      isNullOrUndefined?: (v: unknown) => boolean;
    };
    expect(typeof nodeUtil.isNullOrUndefined).toBe('function');
    expect(nodeUtil.isNullOrUndefined!(null)).toBe(true);
    expect(nodeUtil.isNullOrUndefined!(undefined)).toBe(true);
    expect(nodeUtil.isNullOrUndefined!(0)).toBe(false);
  });

  it('重复调用不报错（幂等）', () => {
    patchNodeUtil();
    expect(() => patchNodeUtil()).not.toThrow();
  });
});
