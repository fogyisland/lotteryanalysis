// test/lottery/collect-outcome.test.ts
//
// 「抓到 0 期」的三态判定：区分「今天本来就没有这一期」和「数据源出问题了」。
import { describe, it, expect } from 'vitest';
import {
  judgeEmptyResponse,
  formatDrawDays,
  DRAW_GRACE_MINUTES,
} from '../../src/lib/lottery/collect-outcome';
import { getGameDefinition, drawMomentOfToday } from '../../src/lib/lottery/catalog';

const ssq = getGameDefinition('ssq')!;
const qlc = getGameDefinition('qlc')!;
const qxc = getGameDefinition('qxc')!;
const dlt = getGameDefinition('dlt')!;
const kl8 = getGameDefinition('kl8')!;

describe('drawMomentOfToday', () => {
  it('每天开奖的彩种返回当天开奖时刻', () => {
    const now = new Date('2026-12-09T10:00:00');
    const at = drawMomentOfToday(kl8.drawSchedule, now);
    expect(at).not.toBeNull();
    expect(at!.getHours()).toBe(21);
    expect(at!.getMinutes()).toBe(30);
  });

  it('非开奖日返回 null', () => {
    // 2026-12-09 是周三；双色球只在周二四日开奖。
    const wednesday = new Date('2026-12-09T10:00:00');
    expect(drawMomentOfToday(ssq.drawSchedule, wednesday)).toBeNull();
    // 2026-12-08 是周二。
    const tuesday = new Date('2026-12-08T10:00:00');
    expect(drawMomentOfToday(ssq.drawSchedule, tuesday)).not.toBeNull();
  });

  it('大乐透只在周一三六开奖', () => {
    const wednesday = new Date('2026-12-09T10:00:00');
    expect(drawMomentOfToday(dlt.drawSchedule, wednesday)).not.toBeNull();
    const tuesday = new Date('2026-12-08T10:00:00');
    expect(drawMomentOfToday(dlt.drawSchedule, tuesday)).toBeNull();
  });
});

describe('judgeEmptyResponse', () => {
  it('今天不开奖 → no_data（不是失败）', () => {
    const now = new Date('2026-12-09T22:00:00'); // 周三，双色球不开奖
    const judged = judgeEmptyResponse(ssq, now, drawMomentOfToday(ssq.drawSchedule, now));
    expect(judged.outcome).toBe('no_data');
    expect(judged.reason).toContain('开奖日');
  });

  it('还没到开奖时间 → no_data', () => {
    const now = new Date('2026-12-08T20:00:00'); // 周二 20:00，双色球 21:15 开奖
    const judged = judgeEmptyResponse(ssq, now, drawMomentOfToday(ssq.drawSchedule, now));
    expect(judged.outcome).toBe('no_data');
    expect(judged.reason).toContain('尚未到开奖时间');
  });

  it('刚过开奖时间（宽限期内）→ no_data，等数据源入库', () => {
    const now = new Date('2026-12-08T21:20:00'); // 开奖后 5 分钟
    const judged = judgeEmptyResponse(ssq, now, drawMomentOfToday(ssq.drawSchedule, now));
    expect(judged.outcome).toBe('no_data');
    expect(judged.reason).toContain('等待数据源入库');
  });

  it('过了宽限期仍无数据 → failed', () => {
    const now = new Date('2026-12-08T23:30:00'); // 开奖后 135 分钟
    const judged = judgeEmptyResponse(ssq, now, drawMomentOfToday(ssq.drawSchedule, now));
    expect(judged.outcome).toBe('failed');
    expect(judged.reason).toContain('仍无数据');
  });

  it('边界：正好在宽限期边界上仍是 no_data（定时采集安排在开奖后 30 分钟）', () => {
    const drawAt = new Date('2026-12-08T21:15:00');
    // 宽限期是闭区间：开奖后正好 30 分钟仍算「等数据源入库」。
    // 快乐8 21:30 开奖、22:00 采集，正好落在边界上 —— 开区间会每天误报一次。
    const atBoundary = new Date(drawAt.getTime() + DRAW_GRACE_MINUTES * 60_000);
    expect(judgeEmptyResponse(ssq, atBoundary, drawAt).outcome).toBe('no_data');
    const justBefore = new Date(atBoundary.getTime() - 1000);
    expect(judgeEmptyResponse(ssq, justBefore, drawAt).outcome).toBe('no_data');
    // 超过宽限期才算失败
    const later = new Date(atBoundary.getTime() + 60_000);
    expect(judgeEmptyResponse(ssq, later, drawAt).outcome).toBe('failed');
  });

  it('快乐8 在 22:00 采集时不误报（21:30 开奖 + 30 分钟宽限）', () => {
    const drawAt = new Date('2026-12-08T21:30:00');
    const now = new Date('2026-12-08T22:00:00');
    const judged = judgeEmptyResponse(kl8, now, drawAt);
    expect(judged.outcome).toBe('no_data');
    expect(judged.reason).toContain('等待数据源入库');
  });

  it('复采校验时刻（23:30）所有彩种都已过宽限期 → 缺数据即失败', () => {
    // 快乐8 21:30 开奖 → 23:30 是 120 分钟，远超 30 分钟宽限 → 失败并告警
    const drawAt = new Date('2026-12-08T21:30:00');
    const now = new Date('2026-12-08T23:30:00');
    expect(judgeEmptyResponse(kl8, now, drawAt).outcome).toBe('failed');
    // 双色球 21:15 开奖 → 23:30 是 135 分钟 → 同样失败
    const ssqDrawAt = new Date('2026-12-08T21:15:00');
    expect(judgeEmptyResponse(ssq, now, ssqDrawAt).outcome).toBe('failed');
  });

  it('未知彩种按最保守处理 → failed', () => {
    const now = new Date('2026-12-08T23:30:00');
    expect(judgeEmptyResponse(undefined, now, null).outcome).toBe('failed');
  });

  it('七星彩每周二五日开奖，空响应按开奖时间判定', () => {
    // 2026-12-08 是周二：七星彩开奖日，21:25 开奖
    const beforeDraw = new Date('2026-12-08T21:00:00');
    const judged = judgeEmptyResponse(qxc, beforeDraw, drawMomentOfToday(qxc.drawSchedule, beforeDraw));
    expect(judged.outcome).toBe('no_data');
    expect(judged.reason).toContain('尚未到开奖时间');

    // 2026-12-09 是周三：七星彩不开奖
    const notDrawDay = new Date('2026-12-09T21:00:00');
    const judged2 = judgeEmptyResponse(qxc, notDrawDay, drawMomentOfToday(qxc.drawSchedule, notDrawDay));
    expect(judged2.outcome).toBe('no_data');
    expect(judged2.reason).toContain('开奖日');
  });
});

describe('开奖时间表与官方一致', () => {
  it('各彩种的开奖时间与开奖日', () => {
    expect(ssq.drawSchedule).toEqual({ drawTime: '21:15', drawDays: [2, 4, 0] });   // 双色球：周二四日日
    expect(qlc.drawSchedule).toEqual({ drawTime: '21:15', drawDays: [1, 3, 5] });   // 七乐彩：周一三五
    expect(dlt.drawSchedule).toEqual({ drawTime: '21:25', drawDays: [1, 3, 6] });   // 大乐透：周一三六
    expect(qxc.drawSchedule).toEqual({ drawTime: '21:25', drawDays: [2, 5, 0] });   // 七星彩：周二五日日
    expect(kl8.drawSchedule).toEqual({ drawTime: '21:30', drawDays: null });       // 快乐8：每天
  });
});

describe('formatDrawDays', () => {
  it('每天开奖', () => {
    expect(formatDrawDays(null)).toBe('每天开奖');
  });

  it('按星期排序输出', () => {
    expect(formatDrawDays([0, 2, 4])).toBe('周日、周二、周四');
  });
});
