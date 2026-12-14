import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { LogStream } from '../../app/admin/logs/[jobUuid]/LogStream';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

describe('<LogStream />', () => {
  it('SSR 渲染 initialContent 在 <pre> 内', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: 'hello\n', initialOffset: 6, fileExists: true,
      }),
    );
    expect(out).toMatch(/<pre[^>]*class="log-stream"[^>]*>/);
    expect(out).toContain('hello');
  });

  it('initialContent 空时显示「等待日志生成…」', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: '', initialOffset: 0, fileExists: false,
      }),
    );
    expect(out).toContain('等待日志生成');
  });

  it('渲染状态行（连接中 / 接收中 / 已结束三种状态之一）并带 live region', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: 'x', initialOffset: 1, fileExists: true,
      }),
    );
    // SSR 首屏一定是 connecting：文案要能看出「正在连」，且状态变化要能被播报。
    expect(out).toMatch(/(正在连接日志流|实时接收中|已结束)/);
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-live="polite"');
  });
});