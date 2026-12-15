// test/train/backend-choice.test.ts
//
// 两种训练后端：原生（@tensorflow/tfjs-node）与纯 JS（NodeJS 版）。
//
// 为什么要有这个开关：
//   · 默认部署是**纯 JS**（少 390 MB 依赖、0 漏洞），但训练慢 3 倍；
//   · 想换原生就手动装一次 tfjs-node —— 脚本会自动优先用它；
//   · 但原生在某些机器上会起不来（老 glibc / CPU 指令不支持）→
//     这时需要一个「强制只用纯 JS」的开关，别无选择地卡在起不来的原生上。
import { describe, it, expect } from 'vitest';
import {
  nativeBackendInstalled, FORCE_PURE_JS_ENV, loadTf,
} from '../../src/lib/predict/tf.js';

describe('训练后端的选择', () => {
  it('能判断原生后端装没装（本机没装 → false）', () => {
    const installed = nativeBackendInstalled();
    expect(typeof installed).toBe('boolean');
    // 本仓库默认不装 tfjs-node（部署形态就是纯 JS）→ 应该是 false
    expect(installed).toBe(false);
  });

  it('强制纯 JS 时即使装了原生也只用纯 JS', async () => {
    const saved = process.env[FORCE_PURE_JS_ENV];
    process.env[FORCE_PURE_JS_ENV] = '1';
    try {
      const { tf, native, nativeError } = await loadTf();
      expect(native).toBe(false);
      expect(tf.getBackend()).not.toBe('tensorflow');
      // 强制纯 JS 也算「原生后端没用上」，必须带上原因（页面与训练拒绝都要用）
      expect(nativeError).toContain(FORCE_PURE_JS_ENV);
    } finally {
      if (saved === undefined) delete process.env[FORCE_PURE_JS_ENV];
      else process.env[FORCE_PURE_JS_ENV] = saved;
    }
  });

  it('loadTf 一定给出 nativeError（原生不可用时说明原因，可用时为 null）', async () => {
    const saved = process.env[FORCE_PURE_JS_ENV];
    delete process.env[FORCE_PURE_JS_ENV];
    try {
      const { native, nativeError } = await loadTf();
      // native=true → 没有原因；native=false → 必须有原因（否则页面无从提示）
      if (native) expect(nativeError).toBeNull();
      else expect(typeof nativeError).toBe('string');
    } finally {
      if (saved !== undefined) process.env[FORCE_PURE_JS_ENV] = saved;
    }
  });

  it('默认（不强制）时能用起来 —— 纯 JS 或原生都行', async () => {
    const saved = process.env[FORCE_PURE_JS_ENV];
    delete process.env[FORCE_PURE_JS_ENV];
    try {
      const { tf } = await loadTf();
      // 能跑一个算子就算数
      const probe = tf.eye(2);
      expect(probe.shape).toEqual([2, 2]);
      probe.dispose();
    } finally {
      if (saved !== undefined) process.env[FORCE_PURE_JS_ENV] = saved;
    }
  });
});
