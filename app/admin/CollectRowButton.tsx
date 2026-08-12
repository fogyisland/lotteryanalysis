'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAction } from './(authed)/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError } from './(authed)/action-types';

export function CollectRowButton({ gameCode }: { gameCode: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<CollectError | null>(null);

  const onClick = () => {
    setErr(null);
    startTransition(async () => {
      const r = await triggerCollectAction(gameCode);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  return (
    <span className="collect-row-button">
      <button
        type="button"
        className="btn btn-collect"
        onClick={onClick}
        disabled={isPending}
        title={err ? collectErrorMessage(err) : '触发该彩种采集'}
      >
        {isPending ? '启动中…' : '采集'}
      </button>
      {err && <span className="collect-error">{collectErrorMessage(err)}</span>}
    </span>
  );
}