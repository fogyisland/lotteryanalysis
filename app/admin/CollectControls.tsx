'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAllAction } from './(authed)/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError } from './(authed)/action-types';

export function CollectControls() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<CollectError | null>(null);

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
    <div className="collect-controls">
      <button
        type="button"
        className="btn"
        onClick={onClick}
        disabled={isPending}
      >
        {isPending ? '启动中…' : '启动全部彩种采集'}
      </button>
      {err && <span className="collect-error">{collectErrorMessage(err)}</span>}
    </div>
  );
}