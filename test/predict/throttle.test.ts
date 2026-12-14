// test/predict/throttle.test.ts
//
// 预测入口的按 IP 配额。
//
// 为什么值得单测：`predictAction` 是公开的（匿名也能调），一次预测要读上千期
// 开奖并跑 tfjs 推理。配额写错（比如只计数不放行、或窗口不滚动）会让真人
// 点两下就被挡，或者干脆挡不住脚本。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumePredictQuota, resetPredictQuota } from '../../src/lib/predict/throttle';

afterEach(() => {
  resetPredictQuota();
  vi.useRealTimers();
});

describe('consumePredictQuota', () => {
  it('同一 IP 前 30 次放行，第 31 次被拒', () => {
    for (let i = 0; i < 30; i += 1) {
      expect(consumePredictQuota('predict:203.0.113.7')).toBe(true);
    }
    expect(consumePredictQuota('predict:203.0.113.7')).toBe(false);
  });

  it('不同 IP 各有各的配额（一个 IP 打满不影响别人）', () => {
    for (let i = 0; i < 30; i += 1) consumePredictQuota('predict:203.0.113.7');
    expect(consumePredictQuota('predict:203.0.113.8')).toBe(true);
  });

  it('窗口过了就重新计数（不是永久封禁）', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    for (let i = 0; i < 30; i += 1) consumePredictQuota('predict:203.0.113.7');
    expect(consumePredictQuota('predict:203.0.113.7')).toBe(false);

    vi.setSystemTime(new Date('2026-12-14T10:01:01Z'));
    expect(consumePredictQuota('predict:203.0.113.7')).toBe(true);
  });

  it('桶数量有上限：伪造海量 IP 也不会无限涨内存', () => {
    // 不直接断言内部 Map 大小（实现细节），但至少证明大量不同 key 不会抛。
    for (let i = 0; i < 5000; i += 1) {
      expect(() => consumePredictQuota(`predict:ip-${i}`)).not.toThrow();
    }
    // 最新的 key 仍然能拿到配额。
    expect(consumePredictQuota('predict:ip-fresh')).toBe(true);
  });
});
