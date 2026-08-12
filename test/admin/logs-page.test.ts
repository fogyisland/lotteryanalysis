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

  it('渲染状态占位行（"等待日志…" / "已停止"）', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: 'x', initialOffset: 1, fileExists: true,
      }),
    );
    expect(out).toMatch(/(等待日志|已停止|实时连接)/);
  });
});