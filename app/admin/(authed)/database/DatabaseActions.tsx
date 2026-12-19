'use client';

import { useState, useTransition } from 'react';
import { analyzeTableAction, repairSchemaAction } from './actions';

export function RepairSchemaButton({ needsAttention }: { needsAttention: boolean }) {
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const handleClick = () => {
    setStatus(null);
    startTransition(async () => {
      try {
        const res = await repairSchemaAction();
        if (res.ok) {
          setStatus({ ok: true, text: res.message });
        } else {
          setStatus({ ok: false, text: res.error });
        }
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setStatus({ ok: false, text: '请求失败，请稍后重试' });
      }
    });
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <button
        type="button"
        className={`btn ${needsAttention ? 'btn-collect' : ''}`}
        disabled={pending}
        onClick={handleClick}
      >
        {pending ? '校验中…' : '校验并补齐结构'}
      </button>
      {status && (
        <span
          role="status"
          className={status.ok ? 'muted' : 'collect-error'}
          style={{ fontSize: 13 }}
        >
          {status.text}
        </span>
      )}
    </div>
  );
}

export function AnalyzeTableButton({ tableName }: { tableName: string }) {
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState<string | null>(null);

  const handleClick = () => {
    setDone(null);
    startTransition(async () => {
      try {
        const res = await analyzeTableAction(tableName);
        setDone(res.ok ? '已刷新' : res.error);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setDone('请求失败，请稍后重试');
      }
    });
  };

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={handleClick}
        style={{ padding: '4px 10px', fontSize: 12 }}
      >
        {pending ? '处理中…' : '更新统计'}
      </button>
      {done && <span className="muted" style={{ fontSize: 12 }}>{done}</span>}
    </span>
  );
}
