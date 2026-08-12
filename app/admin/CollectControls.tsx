'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAllAction } from './(authed)/actions';

export function CollectControls() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const onClick = () => {
    if (!confirm('确认对所有彩种串行触发采集？')) return;
    setErr(null);
    startTransition(async () => {
      const r = await triggerCollectAllAction();
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  return (
    <div style={{ marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center' }}>
      <button
        type="button"
        className="btn"
        onClick={onClick}
        disabled={isPending}
      >
        {isPending ? '启动中…' : '全量重跑所有彩种'}
      </button>
      {err && <span style={{ color: 'crimson', fontSize: 13 }}>{err}</span>}
    </div>
  );
}
