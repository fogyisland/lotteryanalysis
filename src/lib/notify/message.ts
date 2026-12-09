// 把 AlertPayload 渲染成人类可读的中文标题 + 正文（企业微信 markdown 段落）。
// data 保持机器可读（旧 webhook 消费方拿原始 JSON），这里只负责展示层。

import type { AlertPayload } from './types';

export interface NotifyMessage {
  title: string;
  content: string;
}

function lines(...pairs: Array<[string, unknown]>): string {
  return pairs
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `- **${k}**：${String(v)}`)
    .join('\n');
}

function formatNumbers(nums: unknown): string {
  if (!Array.isArray(nums)) return String(nums ?? '');
  return nums.map((n) => String(n).padStart(2, '0')).join(' ');
}

export function renderNotifyMessage(payload: AlertPayload): NotifyMessage {
  if (payload.title || payload.content) {
    return { title: payload.title ?? '通知', content: payload.content ?? '' };
  }

  const d = payload.data;
  switch (payload.event) {
    case 'test':
      return {
        title: '测试消息',
        content: lines(
          ['消息', d.message ?? '这是一条测试报警消息'],
          ['发送人', d.email],
        ),
      };
    case 'schedule_failed':
      return {
        title: '定时采集触发失败',
        content: lines(['错误', d.error]),
      };
    case 'watchdog':
      return {
        title: '任务看门狗告警',
        content: lines(
          ['彩种', d.gameCode],
          ['任务', d.jobUuid],
          ['说明', '采集进程失活，已标记为失败'],
        ),
      };
    case 'job_failed':
      return {
        title: '采集任务失败',
        content: lines(
          ['彩种', Array.isArray(d.games) ? (d.games as string[]).join(', ') : d.gameCode],
          ['错误', d.error],
        ),
      };
    case 'zero_new_draws':
      return {
        title: '采集无新增期号',
        content: lines(
          ['彩种', d.gameName ?? d.gameCode],
          ['说明', '本次采集完成但没有新期号入库，请关注数据源'],
        ),
      };
    case 'collect_done': {
      const games = Array.isArray(d.games) ? (d.games as Array<Record<string, unknown>>) : [];
      const gameLines = games
        .map((g) => `- ${String(g.gameName ?? g.gameCode)}：新增 ${String(g.newCount)} 期`)
        .join('\n');
      return {
        title: '采集完成汇总',
        content:
          `共新增 **${String(d.totalNew ?? 0)}** 期\n${gameLines}` +
          (Array.isArray(d.failures) && (d.failures as string[]).length > 0
            ? `\n失败彩种：${(d.failures as string[]).join(', ')}`
            : ''),
      };
    }
    case 'new_draw':
      return {
        title: `最新开奖 · ${String(d.gameName ?? d.gameCode)}`,
        content: lines(
          ['期号', d.issue],
          ['开奖日', d.drawDate],
          ['主号码', formatNumbers(d.numbersMain)],
          ['特别号', Array.isArray(d.numbersSpecial) && (d.numbersSpecial as unknown[]).length > 0
            ? formatNumbers(d.numbersSpecial)
            : undefined],
          ['本次新增', d.newCount !== undefined ? `${String(d.newCount)} 期` : undefined],
        ),
      };
    case 'predict': {
      const combos = Array.isArray(d.combos) ? (d.combos as Array<Record<string, unknown>>) : [];
      const comboLines = combos
        .map((c, i) => `- 第 ${i + 1} 组：**${formatNumbers(c.combo)}**`)
        .join('\n');
      return {
        title: `预测推荐 · ${String(d.gameName ?? d.gameCode)}`,
        content:
          (comboLines || '- （无推荐组合）') +
          `\n> 仅供娱乐参考，彩票开奖随机，请理性购彩`,
      };
    }
    case 'manual':
      return {
        title: String(d.title ?? '通知'),
        content: String(d.content ?? ''),
      };
    default:
      return { title: String(payload.event), content: JSON.stringify(payload.data) };
  }
}
