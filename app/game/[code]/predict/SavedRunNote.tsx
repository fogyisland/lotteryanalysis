'use client';

import Link from 'next/link';
import { useState } from 'react';

/**
 * 「这次结果已存档」提示条。
 *
 * 早先只有一行「已保存到预测历史 · 查看这次结果」：想在自己的另一台设备
 * 打开这次结果，得先在浏览器里复制地址。这里补一个「复制链接」按钮，
 * 复制的是绝对地址（含域名），粘到手机 / 笔记里就能打开。
 *
 * 注意这是**本人可见**的链接：预测历史按用户隔离，别人打开会看到自己的
 * 空历史，所以文案只说「链接」，不说「分享」。
 */
interface SavedRunNoteProps {
  historyId: number;
}

export default function SavedRunNote({ historyId }: SavedRunNoteProps) {
  const href = `/app/predictions/${historyId}`;
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copyLink(): Promise<void> {
    try {
      // 用当前域名而不是写死 host：反代 / 多域名部署时都对得上
      await navigator.clipboard.writeText(`${window.location.origin}${href}`);
      setState('copied');
      window.setTimeout(() => setState('idle'), 1800);
    } catch (e) {
      // 非 HTTPS、浏览器拒绝或权限被策略禁用都会走到这里
      console.warn('[predict] 复制链接失败：', e);
      setState('failed');
    }
  }

  return (
    <p className="predict-history-note">
      已保存到预测历史 · <Link href={href}>查看这次结果</Link>
      <button type="button" className="link-button" onClick={() => void copyLink()}>
        {state === 'copied' ? '✓ 链接已复制' : '复制链接'}
      </button>
      {state === 'failed' && (
        <span className="predict-history-note-error">
          复制失败（需要 HTTPS 或手动选择地址栏）
        </span>
      )}
    </p>
  );
}
