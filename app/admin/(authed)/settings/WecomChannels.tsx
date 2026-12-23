'use client';

import { useState, useTransition } from 'react';
import { saveWecomChannelsAction, sendWecomChannelTestAction } from './actions';
import { NOTIFY_EVENTS, NOTIFY_EVENT_LABELS } from '../../../../src/lib/notify/types';
import type { NotifyEvent, WecomChannel } from '../../../../src/lib/notify/types';
import { SHARED_ERROR_LABELS } from '../../error-labels';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_payload: '频道配置格式不正确，请刷新页面重试',
  too_many_channels: '频道数量超出上限',
  invalid_channel: '有频道的名称或 Webhook 地址不合法（需以 http:// 或 https:// 开头）',
  no_channel: '找不到该频道，请刷新页面后重试',
  send_failed: '发送失败，请检查 Webhook 地址是否正确',
};

export interface WecomChannelsProps {
  defaults: WecomChannel[];
}

function newChannelId(): string {
  return `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function blankChannel(): WecomChannel {
  return {
    id: newChannelId(),
    name: '',
    webhookUrl: '',
    enabled: true,
    events: ['collect_done', 'new_draw'],
  };
}

export function WecomChannels({ defaults }: WecomChannelsProps) {
  const [channels, setChannels] = useState<WecomChannel[]>(defaults);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function update(id: string, patch: Partial<WecomChannel>): void {
    setChannels((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    setSaved(false);
  }

  function toggleEvent(id: string, event: NotifyEvent): void {
    setChannels((cs) =>
      cs.map((c) =>
        c.id === id
          ? {
              ...c,
              events: c.events.includes(event)
                ? c.events.filter((e) => e !== event)
                : [...c.events, event],
            }
          : c,
      ),
    );
    setSaved(false);
  }

  function onSave(): void {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      try {
        const r = await saveWecomChannelsAction(JSON.stringify(channels));
        if (r.ok) setSaved(true);
        else setError(ERROR_LABELS[r.error] ?? ERROR_LABELS.unknown!);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  }

  function onTest(id: string): void {
    setTestMsg(null);
    startTransition(async () => {
      try {
        const r = await sendWecomChannelTestAction(id);
        setTestMsg(r.ok ? '测试消息已发送' : `测试失败：${ERROR_LABELS[r.error] ?? ERROR_LABELS.unknown!}`);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setTestMsg('请求失败，请稍后重试');
      }
    });
  }

  return (
    <section>
      <h3>企业微信群通知</h3>
      <p>每个群配置一个群机器人 Webhook，可分别订阅要接收的事件。</p>
      {channels.map((c) => (
        <fieldset key={c.id} style={{ marginBottom: 12 }}>
          <legend>{c.name || '未命名频道'}</legend>
          <label>
            名称：
            <input
              type="text"
              value={c.name}
              maxLength={64}
              onChange={(e) => update(c.id, { name: e.target.value })}
            />
          </label>{' '}
          <label>
            Webhook URL：
            <input
              type="url"
              value={c.webhookUrl}
              placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
              // 固定 360px 在窄屏上会把整块内容撑出容器（手机上要横向拖）。
              // 上限留着，宽度改成随容器收缩。
              style={{ width: '100%', maxWidth: 360, minWidth: 0 }}
              onChange={(e) => update(c.id, { webhookUrl: e.target.value })}
            />
          </label>{' '}
          <label>
            <input
              type="checkbox"
              checked={c.enabled}
              onChange={(e) => update(c.id, { enabled: e.target.checked })}
            />
            启用
          </label>
          <div>
            {NOTIFY_EVENTS.map((ev) => (
              <label key={ev} style={{ display: 'inline-block', marginRight: 10 }}>
                <input
                  type="checkbox"
                  checked={c.events.includes(ev)}
                  onChange={() => toggleEvent(c.id, ev)}
                />
                {NOTIFY_EVENT_LABELS[ev]}
              </label>
            ))}
          </div>
          <button type="button" className="btn btn-collect" disabled={isPending} onClick={() => onTest(c.id)}>
            测试发送
          </button>{' '}
          <button
            type="button"
            className="btn btn-collect btn-danger"
            disabled={isPending}
            onClick={() => {
              setChannels((cs) => cs.filter((x) => x.id !== c.id));
              setSaved(false);
            }}
          >
            删除
          </button>
        </fieldset>
      ))}
      <p>
        <button
          type="button"
          className="btn"
          disabled={isPending || channels.length >= 10}
          onClick={() => {
            setChannels((cs) => [...cs, blankChannel()]);
            setSaved(false);
          }}
        >
          添加频道
        </button>{' '}
        <button type="button" className="btn" disabled={isPending} onClick={onSave}>
          {isPending ? '处理中…' : '保存频道配置'}
        </button>
      </p>
      {saved && <p className="save-success" role="status">企业微信频道已保存。</p>}
      {error && <p className="collect-error" role="alert">保存失败：{error}</p>}
      {testMsg && <p className={testMsg.startsWith('测试失败') ? 'collect-error' : 'save-success'} role="status">{testMsg}</p>}
    </section>
  );
}
