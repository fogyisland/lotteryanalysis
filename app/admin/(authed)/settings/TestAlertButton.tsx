'use client';

import { useTransition, useState } from 'react';
import { sendTestAlertAction } from './actions';

export function TestAlertButton() {
  const [isPending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={isPending}
        onClick={() => {
          startTransition(async () => {
            const r = await sendTestAlertAction();
            setMsg(r.ok ? '已发送（请检查 webhook 接收方）' : `失败：${r.error}`);
          });
        }}
      >
        {isPending ? '发送中…' : '发送测试消息'}
      </button>
      {msg && <span className={msg.startsWith('失败') ? 'collect-error' : 'save-success'} role="status">{msg}</span>}
    </>
  );
}
