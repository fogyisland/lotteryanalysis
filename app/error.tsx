'use client';

// 路由级错误边界：任何页面在渲染/取数时抛出未捕获异常，都落在这里。
//
// 为什么需要它：没有 error.tsx 时，生产环境抛错会直接落到 Next 内置的
// 500 页（一句英文 + 没有出口），用户既不知道发生了什么，也回不到可用页面。
// 有了它至少能：说明「是这一页坏了、不是整站坏了」、给出重试与返回入口，
// 并把 digest 显示出来 —— 运维可以在服务端日志里按这个 ID 找到堆栈。
import { useEffect } from 'react';
import Link from 'next/link';

interface ErrorBoundaryProps {
  error: unknown;
  /** Next 16 的重试：会重新取数并重新渲染这一段。 */
  retry: () => void;
}

/** 服务端错误的 digest（浏览器里只拿得到这个，拿不到 message）。 */
function errorDigest(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === 'string' ? digest : undefined;
}

export default function RouteError({ error, retry }: ErrorBoundaryProps) {
  const digest = errorDigest(error);

  useEffect(() => {
    // 浏览器控制台留一份，方便用户截图反馈；服务端日志里是同一件事。
    console.error('[ui] 页面渲染失败：', error);
  }, [error]);

  return (
    <main id="main-content" className="fallback-shell">
      <div className="fallback-card">
        <h1 className="fallback-title">这一页出了点问题</h1>
        <p className="fallback-text">
          页面在渲染时遇到意外错误。数据本身没有损坏，刷新或重试通常就能恢复。
          如果反复出现，把下面的错误编号发给管理员，他能在服务端日志里查到具体原因。
        </p>
        {digest ? (
          <p className="fallback-code">
            错误编号：<code>{digest}</code>
          </p>
        ) : null}
        <div className="fallback-actions">
          <button type="button" className="fallback-button" onClick={() => retry()}>
            重试
          </button>
          <Link className="fallback-link" href="/app">
            返回个人空间
          </Link>
        </div>
      </div>
    </main>
  );
}
