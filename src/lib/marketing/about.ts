// 关于页内容（/about）。
//
// 项目自述：做什么、怎么做的、谁做的、怎么参与。
// 与 marketing/meta.ts 的关系：meta.ts 是「品牌常量」（名字/网址/仓库），这里是「长文说明」，
// 两边不重复维护同一件事 —— meta.ts 仍是名字与链接的唯一来源。

export interface AboutFact {
  label: string;
  value: string;
  note?: string;
}

export interface AboutStackItem {
  name: string;
  role: string;
}

export interface AboutCredit {
  name: string;
  role: string;
}

/** 项目基本信息。 */
export const ABOUT_FACTS: AboutFact[] = [
  { label: '项目名称', value: '洛书数洛（Luòshū）', note: '九宫数理，洛书之美' },
  { label: '定位', value: '开源彩票数据分析与数理预测平台', note: 'Web 控制台 + MCP 接口' },
  { label: '性质', value: '完全免费、非商业', note: '不投注、不收费、不投放广告、不出售用户数据' },
  { label: '协议', value: 'Apache License 2.0', note: '算法实现与数据流程公开，可审计' },
  { label: '仓库', value: 'github.com/fogyisland/lotteryanalysis' },
];

/** 技术栈：用了什么，为什么用它。 */
export const ABOUT_STACK: AboutStackItem[] = [
  { name: 'Next.js 16', role: 'App Router 服务端渲染与 API 路由，标准 next start 进程部署' },
  { name: 'React 19 + TypeScript', role: '严格模式全量类型检查，杜绝「跑起来才知道」' },
  { name: 'MySQL 8', role: '开奖数据、奖级、中奖地区、预测快照、任务与审计日志' },
  { name: 'TensorFlow.js', role: 'LSTM 序列模型；原生后端不可用时自动退回纯 JS 实现（慢但结果一致）' },
  { name: 'MCP SDK', role: '把 8 个 lottery_* 工具暴露给 AI 客户端，HTTP 与 stdio 两种传输' },
  { name: '宝塔面板 / Nginx', role: '反向代理与 HTTPS，Node 项目托管（npm run start）' },
];

/** 数据来源与更新机制。 */
export const ABOUT_DATA: AboutFact[] = [
  { label: '来源', value: '中彩网、澳客网等公开开奖公告', note: '只采集公开信息，不抓取任何非公开数据' },
  { label: '更新', value: '每天 22:00 自动采集，23:30 复核', note: '复核轮次只做告警，不打扰' },
  { label: '规模', value: '8 个彩种、3.8 万余期开奖', note: '含奖级与中奖地区分布' },
  { label: '可迁移', value: '一键导出/导入 ZIP', note: '换机器时把数据整体搬过去' },
];

/** 作者与致谢。 */
export const ABOUT_AUTHORS: AboutCredit[] = [
  {
    name: '徐鹏',
    role: '项目作者与维护者（GitHub: fogyisland）：架构、数据管线、模型、Web 控制台、MCP 接口',
  },
];

export const ABOUT_CREDITS: AboutCredit[] = [
  { name: '中国福利彩票 / 中国体育彩票', role: '开奖公告为公开信息，本项目仅做整理与统计' },
  { name: '彩种玩法目录（catalog）', role: '各彩种的号码规则、机构、特别号规则集中在单一目录维护' },
  { name: '社区贡献者', role: '新数据源、模型改进、界面与文档 —— 欢迎提 Issue 与 PR' },
];
