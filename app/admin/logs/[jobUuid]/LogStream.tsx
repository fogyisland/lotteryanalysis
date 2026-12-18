'use client';

import { useEffect, useRef, useState } from 'react';

/** SSE `end` 事件带的是任务状态码（job.status），这里翻成中文。 */
const END_LABELS: Record<string, string> = {
  done: '任务已完成',
  failed: '任务失败',
  cancelled: '任务已取消',
  rolled_back: '任务已回滚',
};

export function LogStream(props: {
  jobUuid: string;
  initialContent: string;
  initialOffset: number;
  fileExists: boolean;
  /** 首屏内容是否只取了文件末尾（文件大于 200 KB）。 */
  truncated?: boolean;
}): React.ReactNode {
  const [content, setContent] = useState(props.initialContent);
  const [status, setStatus] = useState<'connecting' | 'streaming' | 'closed' | 'error'>(
    'connecting',
  );
  const [endStatus, setEndStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const autoScrollRef = useRef(true);

  const onScroll = (): void => {
    const el = preRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoScrollRef.current = distFromBottom < 20;
  };

  useEffect(() => {
    const url = `/admin/logs/${encodeURIComponent(props.jobUuid)}/stream?from=${props.initialOffset}`;
    const es = new EventSource(url);

    es.addEventListener('data', (e: MessageEvent) => {
      setContent((prev) => prev + (typeof e.data === 'string' ? e.data : ''));
      setStatus('streaming');
    });

    es.addEventListener('end', (e: MessageEvent) => {
      setStatus('closed');
      setEndStatus(typeof e.data === 'string' ? e.data : null);
      es.close();
    });

    es.addEventListener('error', (e: MessageEvent) => {
      // SSE error event 自定义 data；也可能是 EventSource 网络错（无 data）
      const data = typeof e.data === 'string' ? e.data : null;
      if (data) {
        setErrorMsg(data);
        setStatus('error');
        es.close();
      } else {
        setStatus('error');
        es.close();
      }
    });

    return () => { es.close(); };
  }, [props.jobUuid, props.initialOffset]);

  useEffect(() => {
    if (autoScrollRef.current && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [content]);

  // 四种状态各有独立文案：早先「连接中」与「接收中」用同一句话，用户分不清
  // 「连上了没有」；出错时还把服务端的英文错误原样贴出来。
  const statusText =
    status === 'connecting' ? '正在连接日志流…' :
    status === 'streaming' ? '实时接收中（任务结束后自动断开）' :
    status === 'closed' ? `已结束：${END_LABELS[endStatus ?? ''] ?? '任务已结束'}` :
    status === 'error'
      ? '日志流已中断（任务可能已经结束，或网络断开）—— 刷新页面可看到完整日志'
      : '';
  const isBusy = status === 'connecting' || status === 'streaming';

  return (
    <section className="log-stream-section">
      {/* role=status + aria-live：读屏用户不会盯着一个不断变长的 <pre>，
          连接状态的变化必须主动播报一次（初始渲染不播报，所以用 aria-live
          而不是 role=alert —— 后者会把「正在连接」也当成警告念）。 */}
      <p className={`log-status log-status-${status} muted`} role="status" aria-live="polite">
        <span className="log-status-dot" aria-hidden="true" />
        {statusText}
        {status === 'error' && errorMsg ? <span className="sr-only">（{errorMsg}）</span> : null}
      </p>
      {props.truncated && (
        <p className="muted">
          日志文件较大，页面只显示最后 200 KB；任务结束后可下载完整日志。
        </p>
      )}
      <pre
        ref={preRef}
        className="log-stream"
        onScroll={onScroll}
        aria-busy={isBusy}
        aria-label="任务日志"
      >
        {content || (props.fileExists ? '' : '等待日志生成…')}
      </pre>
    </section>
  );
}