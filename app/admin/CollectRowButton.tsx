'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAction } from './(authed)/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError, CollectMode } from './(authed)/action-types';

export function CollectRowButton({ gameCode }: { gameCode: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<CollectError | null>(null);

  const onClick = (mode: CollectMode) => {
    if (mode === 'full') {
      const confirmed = confirm(
        `确认拉取 ${gameCode} 的全部历史开奖？\n\n`
        + '会逐页抓取该彩种的全部历史，可能耗时数十分钟；\n'
        + '任务运行期间该彩种无法触发其他采集。',
      );
      if (!confirmed) return;
    }
    setErr(null);
    startTransition(async () => {
      try {
        const r = await triggerCollectAction(gameCode, mode);
        if (!r.ok) setErr(r.error);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        alert('请求失败，请稍后重试');
      }
    });
  };

  return (
    <span className="collect-row-button">
      <button
        type="button"
        className="btn btn-collect"
        onClick={() => onClick('recent')}
        disabled={isPending}
        title={err ? collectErrorMessage(err) : '按采集范围抓取该彩种最近若干期'}
      >
        {isPending ? '启动中…' : '采集'}
      </button>
      <button
        type="button"
        className="btn btn-collect btn-history"
        onClick={() => onClick('full')}
        disabled={isPending}
        title={err ? collectErrorMessage(err) : '拉取该彩种全部历史开奖'}
      >
        {isPending ? '启动中…' : '全量'}
      </button>
      {err && <span className="collect-error" role="alert">{collectErrorMessage(err)}</span>}
    </span>
  );
}
