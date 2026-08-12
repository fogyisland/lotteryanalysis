'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAction } from './(authed)/actions';

export function CollectRowButton({ gameCode }: { gameCode: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const onClick = () => {
    setErr(null);
    startTransition(async () => {
      const r = await triggerCollectAction(gameCode);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      className="btn btn-collect"
      onClick={onClick}
      disabled={isPending}
      title={err ?? '触发该彩种采集'}
    >
      {isPending ? '启动中…' : '采集'}
    </button>
  );
}
