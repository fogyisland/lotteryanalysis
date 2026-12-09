// 通知系统公共类型。单一事实来源。
//
// AlertEvent / AlertPayload 原先定义在 src/lib/scheduler/alerts.ts，
// 引入企业微信多群通知后移动到此处（alerts.ts 再导出以保持旧 import 兼容），
// 避免 notify 层与 scheduler 层循环依赖。

export type NotifyEvent =
  | 'schedule_failed'
  | 'watchdog'
  | 'job_failed'
  | 'zero_new_draws'
  | 'collect_done'
  | 'new_draw'
  | 'predict'
  | 'manual'
  | 'test';

/** 兼容旧名。 */
export type AlertEvent = NotifyEvent;

export interface AlertPayload {
  source: 'lottery';
  event: NotifyEvent;
  ts: string;
  data: Record<string, unknown>;
  /** 可选：覆盖默认消息标题（主要用于 manual 自定义推送）。 */
  title?: string;
  /** 可选：覆盖默认消息正文。 */
  content?: string;
}

/** 企业微信群机器人（一个群一个 webhook）。 */
export interface WecomChannel {
  id: string;
  name: string;
  webhookUrl: string;
  enabled: boolean;
  /** 订阅的事件列表；空数组表示不接收任何事件。 */
  events: NotifyEvent[];
}

export interface NotifyConfig {
  channels: WecomChannel[];
}

export const NOTIFY_EVENTS: NotifyEvent[] = [
  'schedule_failed',
  'watchdog',
  'job_failed',
  'zero_new_draws',
  'collect_done',
  'new_draw',
  'predict',
  'manual',
  'test',
];

export const NOTIFY_EVENT_LABELS: Record<NotifyEvent, string> = {
  schedule_failed: '定时采集触发失败',
  watchdog: '任务看门狗告警',
  job_failed: '采集任务失败',
  zero_new_draws: '采集无新增期号',
  collect_done: '采集完成汇总',
  new_draw: '最新开奖推送',
  predict: '预测结果推送',
  manual: '手动自定义推送',
  test: '测试消息',
};
