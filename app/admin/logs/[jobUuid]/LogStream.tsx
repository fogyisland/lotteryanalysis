'use client';

export function LogStream(props: {
  jobUuid: string;
  initialContent: string;
  initialOffset: number;
  fileExists: boolean;
}): React.ReactNode {
  return <pre className="log-stream">{props.initialContent || '等待日志生成…'}</pre>;
}