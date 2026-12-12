// src/lib/train/backend.ts —— 训练准入检查（本机不训练）。
import { describe, it, expect, afterEach } from 'vitest';
import {
  checkTrainingBackend,
  slowBackendAllowed,
  SLOW_BACKEND_NOTICE,
  trainingAllowedHere,
} from '../../src/lib/train/backend';

describe('训练准入检查', () => {
  it('有原生后端 → 放行', () => {
    expect(checkTrainingBackend(true, false)).toEqual({ allowed: true, message: null });
  });

  it('没有原生后端 → 默认拒绝，并给出「去服务器训练」的指引', () => {
    const result = checkTrainingBackend(false, false);
    expect(result.allowed).toBe(false);
    expect(result.message).toBe(SLOW_BACKEND_NOTICE);
    expect(result.message).toContain('拒绝训练');
    expect(result.message).toContain('/admin/train');
    expect(result.message).toContain('--allow-slow-backend');
    // 服务器用纯 JS 后端部署时的开关也要写在提示里
    expect(result.message).toContain('LOTTERY_ALLOW_SLOW_TRAINING');
  });

  it('显式 --allow-slow-backend → 放行（本机冒烟验证用）', () => {
    expect(checkTrainingBackend(false, true)).toEqual({ allowed: true, message: null });
  });
});

describe('慢后端的放行开关', () => {
  it('没有命令行参数也没有环境变量 → 不放行', () => {
    expect(slowBackendAllowed(undefined, {})).toBe(false);
    expect(slowBackendAllowed(false, {})).toBe(false);
  });

  it('命令行 --allow-slow-backend → 放行', () => {
    expect(slowBackendAllowed(true, {})).toBe(true);
  });

  it('环境变量 LOTTERY_ALLOW_SLOW_TRAINING=1 → 放行（服务器纯 JS 部署用）', () => {
    expect(slowBackendAllowed(undefined, { LOTTERY_ALLOW_SLOW_TRAINING: '1' })).toBe(true);
  });

  it('环境变量是别的值 → 不放行（必须精确等于 1）', () => {
    expect(slowBackendAllowed(undefined, { LOTTERY_ALLOW_SLOW_TRAINING: '0' })).toBe(false);
    expect(slowBackendAllowed(undefined, { LOTTERY_ALLOW_SLOW_TRAINING: 'true' })).toBe(false);
  });
});

describe('计划训练的准入（本机判断）', () => {
  const saved = process.env.LOTTERY_ALLOW_SLOW_TRAINING;

  afterEach(() => {
    if (saved === undefined) delete process.env.LOTTERY_ALLOW_SLOW_TRAINING;
    else process.env.LOTTERY_ALLOW_SLOW_TRAINING = saved;
  });

  it('Windows → 不允许计划训练（没有原生 binding，会退纯 JS 还弹窗）', () => {
    delete process.env.LOTTERY_ALLOW_SLOW_TRAINING;
    const result = trainingAllowedHere();
    if (process.platform === 'win32') {
      expect(result.allowed).toBe(false);
      expect(result.message).toContain('Windows');
      expect(result.message).toContain('服务器');
    } else {
      expect(result.allowed).toBe(true);
    }
  });

  it('设了 LOTTERY_ALLOW_SLOW_TRAINING=1 → 放行（显式覆盖）', () => {
    process.env.LOTTERY_ALLOW_SLOW_TRAINING = '1';
    expect(trainingAllowedHere()).toEqual({ allowed: true, message: null });
  });
});
