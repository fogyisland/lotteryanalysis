import { describe, it, expect } from 'vitest';
import { renderNotifyMessage } from '../../src/lib/notify/message';
import type { AlertPayload } from '../../src/lib/notify/types';

function payload(event: AlertPayload['event'], data: Record<string, unknown> = {}, extra: Partial<AlertPayload> = {}): AlertPayload {
  return { source: 'lottery', event, ts: 't', data, ...extra };
}

describe('renderNotifyMessage', () => {
  it('manual 事件用 data.title / data.content 兜底', () => {
    const m = renderNotifyMessage(payload('manual', { title: '自定义标题', content: '自定义内容' }));
    expect(m).toEqual({ title: '自定义标题', content: '自定义内容' });
  });

  it('payload.title/content 覆盖默认渲染', () => {
    const m = renderNotifyMessage(payload('new_draw', {}, { title: 'T', content: 'C' }));
    expect(m).toEqual({ title: 'T', content: 'C' });
  });

  it('new_draw 渲染期号与号码（补零）', () => {
    const m = renderNotifyMessage(payload('new_draw', {
      gameName: '双色球', issue: '2026080', drawDate: '2026-08-20',
      numbersMain: [1, 2, 3, 4, 5, 6], numbersSpecial: [9], newCount: 1,
    }));
    expect(m.title).toContain('双色球');
    expect(m.content).toContain('2026080');
    expect(m.content).toContain('01 02 03 04 05 06');
    expect(m.content).toContain('09');
  });

  it('未知事件回退为 JSON 兜底（不抛）', () => {
    const m = renderNotifyMessage(payload('schedule_failed'));
    expect(m.title).toBe('定时采集触发失败');
  });
});
