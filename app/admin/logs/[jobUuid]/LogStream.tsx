'use client';

import { useEffect, useRef, useState } from 'react';

export function LogStream(props: {
  jobUuid: string;
  initialContent: string;
  initialOffset: number;
  fileExists: boolean;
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

  const statusText =
    status === 'connecting' ? '实时连接中…' :
    status === 'streaming' ? '实时连接中…' :
    status === 'closed' ? `已停止（${endStatus ?? 'done'}）` :
    status === 'error' ? `连接出错：${errorMsg ?? 'unknown'}` :
    '';

  return (
    <section className="log-stream-section">
      <p className={`log-status log-status-${status} muted`}>
        <span className="log-status-dot" aria-hidden="true" />
        {statusText}
      </p>
      <pre ref={preRef} className="log-stream" onScroll={onScroll}>
        {content || (props.fileExists ? '' : '等待日志生成…')}
      </pre>
    </section>
  );
}