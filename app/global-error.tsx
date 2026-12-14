'use client';

// 根布局本身的错误边界。
//
// 它替换整个文档（所以必须自带 <html>/<body>），且**拿不到 globals.css** ——
// 样式只能内联。这里只做最低限度的可读性 + 一条「重试」出路：根布局挂了
// 通常是数据库/配置级别的故障，页面越简单越不容易再挂一次。
import { useEffect, type CSSProperties } from 'react';

interface GlobalErrorProps {
  error: unknown;
  retry: () => void;
}

/** 服务端错误的 digest（浏览器里只拿得到这个，拿不到 message）。 */
function errorDigest(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === 'string' ? digest : undefined;
}

const STYLES = {
  body: {
    margin: 0,
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    background: '#0b1011',
    color: '#edf2ef',
    fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
  } satisfies CSSProperties,
  card: {
    width: '100%',
    maxWidth: '520px',
    padding: '28px',
    background: '#121a1b',
    border: '1px solid #24302f',
    borderRadius: '12px',
  } satisfies CSSProperties,
  title: { margin: '0 0 12px', fontSize: '1.15rem' } satisfies CSSProperties,
  text: {
    margin: '0 0 16px',
    color: '#9aa9a4',
    fontSize: '.88rem',
    lineHeight: 1.8,
  } satisfies CSSProperties,
  code: {
    margin: '0 0 20px',
    color: '#71817b',
    fontSize: '.78rem',
  } satisfies CSSProperties,
  button: {
    padding: '9px 18px',
    color: '#10201c',
    background: '#73c6b0',
    border: 'none',
    borderRadius: '8px',
    fontSize: '.86rem',
    cursor: 'pointer',
  } satisfies CSSProperties,
};

export default function GlobalError({ error, retry }: GlobalErrorProps) {
  const digest = errorDigest(error);

  useEffect(() => {
    console.error('[ui] 根布局渲染失败：', error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body style={STYLES.body}>
        <div style={STYLES.card}>
          <h1 style={STYLES.title}>站点暂时无法渲染</h1>
          <p style={STYLES.text}>
            服务在启动或加载基础配置时出错（常见原因是数据库连接不可用）。
            重试一次；如果一直这样，请检查服务端日志里的启动信息。
          </p>
          {digest ? (
            <p style={STYLES.code}>
              错误编号：<code>{digest}</code>
            </p>
          ) : null}
          <button type="button" style={STYLES.button} onClick={() => retry()}>
            重试
          </button>
        </div>
      </body>
    </html>
  );
}
