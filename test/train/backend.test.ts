// src/lib/train/backend.ts —— 训练准入检查（本机不训练）。
import { describe, it, expect } from 'vitest';
import { checkTrainingBackend, SLOW_BACKEND_NOTICE } from '../../src/lib/train/backend';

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
  });

  it('显式 --allow-slow-backend → 放行（本机冒烟验证用）', () => {
    expect(checkTrainingBackend(false, true)).toEqual({ allowed: true, message: null });
  });
});
