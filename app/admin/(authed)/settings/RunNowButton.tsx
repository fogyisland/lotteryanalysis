'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { runNowAction } from './actions';

export function RunNowButton() {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      disabled={isPending}
      onClick={() => {
        startTransition(async () => {
          try {
            const r = await runNowAction();
            if (r.ok) router.refresh();
            else alert(r.error + (r.existingJobUuid ? `（已有 job ${r.existingJobUuid}）` : ''));
          } catch (actionError) {
            console.error('[ui] 操作请求失败：', actionError);
            alert('请求失败，请稍后重试');
          }
        });
      }}
    >
      {isPending ? '启动中…' : '立即运行'}
    </button>
  );
}