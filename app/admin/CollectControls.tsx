'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAllAction } from './(authed)/actions';
import { collectErrorMessage } from './(authed)/action-error-messages';
import type { CollectError, CollectMode } from './(authed)/action-types';

const CONFIRM_TEXT: Record<CollectMode, string> = {
  recent: '确认对所有彩种串行触发采集？\n\n会按「通知与调度」中的采集范围抓取每个彩种最近若干期。',
  full:
    '确认对所有彩种拉取全量历史？\n\n'
    + '会逐页抓取每个彩种的全部历史开奖，8 个彩种串行可能耗时数十分钟到数小时；\n'
    + '任务运行期间同一彩种无法再触发其他采集。\n'
    + '建议先在下表对单个彩种试跑「全量」。',
};

export function CollectControls() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<CollectError | null>(null);

  const onClick = (mode: CollectMode) => {
    if (!confirm(CONFIRM_TEXT[mode])) return;
    setErr(null);
    startTransition(async () => {
      try {
        const r = await triggerCollectAllAction(mode);
        if (!r.ok) setErr(r.error);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        alert('请求失败，请稍后重试');
      }
    });
  };

  return (
    <div className="collect-controls">
      <button
        type="button"
        className="btn"
        onClick={() => onClick('recent')}
        disabled={isPending}
      >
        {isPending ? '启动中…' : '启动全部彩种采集'}
      </button>
      <button
        type="button"
        className="btn btn-history"
        onClick={() => onClick('full')}
        disabled={isPending}
        title="忽略「采集范围」设置，逐页抓取每个彩种的全部历史开奖"
      >
        {isPending ? '启动中…' : '拉取全部历史'}
      </button>
      {err && <span className="collect-error" role="alert">{collectErrorMessage(err)}</span>}
    </div>
  );
}
