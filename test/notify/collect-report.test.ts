import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { writeSetting } from '../../src/lib/settings';
import { reportCollectResults, isScheduledTrigger, type GameCollectResult } from '../../src/lib/notify/collect-report';

let fetchMock: ReturnType<typeof vi.fn>;

function result(over: Partial<GameCollectResult> = {}): GameCollectResult {
  return {
    gameCode: 'ssq',
    gameName: '双色球',
    newCount: 1,
    fetched: 1,
    outcome: 'fetched',
    reason: '抓到 1 期，新增 1 期',
    drawAt: null,
    latest: {
      issue: '2026080',
      drawDate: '2026-08-20',
      numbersMain: [1, 2, 3, 4, 5, 6],
      numbersSpecial: [9],
    },
    ...over,
  };
}

/** 订阅全部事件的群频道。 */
async function subscribeAll(events: string[]): Promise<void> {
  await writeSetting(getTestPool(), 'notify', {
    channels: [{
      id: 'ch1', name: '群1', webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
      enabled: true, events,
    }],
  });
}

function sentBodies(): string[] {
  return fetchMock.mock.calls.map((c) => {
    const init = (c as [string, RequestInit])[1];
    return (JSON.parse(init.body as string)).markdown.content as string;
  });
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  fetchMock = vi.fn().mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }))),
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isScheduledTrigger 判定', () => {
  it('triggerUserId=null 且无手动标记 → 定时', () => {
    expect(isScheduledTrigger({ triggerUserId: null, options: { replay: false } })).toBe(true);
  });

  it('MCP/手动触发（trigger=manual）→ 非定时', () => {
    expect(isScheduledTrigger({ triggerUserId: null, options: { replay: false, trigger: 'manual' } })).toBe(false);
  });

  it('triggerUserId 非空（后台立即运行）→ 非定时', () => {
    expect(isScheduledTrigger({ triggerUserId: 1, options: {} })).toBe(false);
  });

  it('无 job（独立 CLI）→ 非定时', () => {
    expect(isScheduledTrigger(null)).toBe(false);
  });
});

describe('reportCollectResults 事件外发', () => {
  it('有新增 → 推送最新开奖 + 采集汇总', async () => {
    await subscribeAll(['new_draw', 'collect_done']);
    await reportCollectResults(getTestPool(), {
      results: [result()], failures: [], scheduled: true,
    });
    const bodies = sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies.some((b) => b.includes('最新开奖') && b.includes('2026080'))).toBe(true);
    expect(bodies.some((b) => b.includes('采集完成汇总') && b.includes('新增 **1** 期'))).toBe(true);
  });

  it('无新增且定时触发 → zero_new_draws 告警', async () => {
    await subscribeAll(['zero_new_draws']);
    await reportCollectResults(getTestPool(), {
      results: [result({ newCount: 0, latest: null })], failures: [], scheduled: true,
    });
    const bodies = sentBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('采集无新增期号');
  });

  it('无新增但手动触发 → 不发 zero_new_draws', async () => {
    await subscribeAll(['zero_new_draws']);
    await reportCollectResults(getTestPool(), {
      results: [result({ newCount: 0, latest: null })], failures: [], scheduled: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('有失败彩种 → job_failed 告警', async () => {
    await subscribeAll(['job_failed']);
    await reportCollectResults(getTestPool(), {
      results: [], failures: ['dlt'], scheduled: false,
    });
    const bodies = sentBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('采集任务失败');
    expect(bodies[0]).toContain('dlt');
  });

  it('手动触发且无新增无失败 → 什么都不发', async () => {
    await subscribeAll(['collect_done', 'new_draw', 'zero_new_draws', 'job_failed']);
    await reportCollectResults(getTestPool(), {
      results: [result({ newCount: 0, latest: null })], failures: [], scheduled: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('reportCollectResults 自动预测推送', () => {
  afterEach(() => {
    vi.doUnmock('../../src/lib/predict/run-predict');
  });

  it('订阅 predict 且有新增 → 跑预测并推送推荐组合', async () => {
    vi.doMock('../../src/lib/predict/run-predict', () => ({
      DEFAULT_WEIGHT_CONFIG: {},
      runPredict: vi.fn(async () => ({
        ok: true,
        topCombinations: [
          { combo: [1, 2, 3, 4, 5, 6], finalScore: 0.9 },
          { combo: [2, 3, 4, 5, 6, 7], finalScore: 0.8 },
          { combo: [3, 4, 5, 6, 7, 8], finalScore: 0.7 },
          { combo: [4, 5, 6, 7, 8, 9], finalScore: 0.6 },
        ],
        computedAt: '2026-08-28T00:00:00Z',
      })),
    }));
    await subscribeAll(['predict']);
    await reportCollectResults(getTestPool(), {
      results: [result()], failures: [], scheduled: false,
    });
    const bodies = sentBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('预测推荐');
    // 只推前 3 组
    expect(bodies[0]).toContain('01 02 03 04 05 06');
    expect(bodies[0]).toContain('03 04 05 06 07 08');
    expect(bodies[0]).not.toContain('04 05 06 07 08 09');
  });

  it('未订阅 predict → 仍然跑预测（为了积累评测记录），但不推送', async () => {
    // 预测记录（model_predictions）是「模型版本评测」的唯一数据来源：
    // 没有每天的记录，开奖后就没有命中/Brier 可回填，「哪个模型更准」永远比不出来。
    // 推送仍然只发给订阅者（fireWebhook 按通道的 events 过滤）。
    const runPredict = vi.fn(async () => ({
      ok: true,
      topCombinations: [{ combo: [1, 2, 3, 4, 5, 6], finalScore: 0.9 }],
      computedAt: '2026-08-28T00:00:00Z',
    }));
    vi.doMock('../../src/lib/predict/run-predict', () => ({
      DEFAULT_WEIGHT_CONFIG: {},
      runPredict,
    }));
    await subscribeAll(['new_draw']);
    await reportCollectResults(getTestPool(), {
      results: [result()], failures: [], scheduled: false,
    });
    expect(runPredict).toHaveBeenCalledTimes(1);
    // 但没有订阅 predict → 不推预测内容
    const bodies = sentBodies();
    expect(bodies.some((b) => b.includes('预测推荐'))).toBe(false);
  });
});
