// 帮助页内容（/help）。
//
// 为什么放 TS 而不是 content/*.md：现有的 markdown 解析器（src/lib/marketing/content.ts）
// 只支持「一层数组」，而帮助内容是「章节 → 条目」两层结构。营销页的 Features /
// PricingBlock 也是同样的做法（组件内写死常量），这里保持一致。
//
// 文案原则：说清楚「这个功能能干什么、怎么用」，不写营销话术；
// 涉及预测的地方必须带上「仅供娱乐参考」的免责说明。

export interface HelpEntry {
  title: string;
  body: string;
}

export interface HelpSection {
  /** 章节标识（锚点用） */
  id: string;
  title: string;
  /** 章节一句话导语 */
  lead?: string;
  entries: HelpEntry[];
}

export interface HelpModule {
  id: string;
  title: string;
  desc: string;
  /** 该模块在站内的入口 */
  href: string;
  hrefLabel: string;
  icon: 'data' | 'model' | 'mcp' | 'space' | 'admin' | 'backup';
}

/** 快速开始：三步。 */
export const HELP_STEPS: HelpEntry[] = [
  {
    title: '① 注册一个账号',
    body: '打开右上角「进入个人空间」，用邮箱注册。首个注册账号自动成为管理员（用于初始化系统），'
      + '之后的注册均为普通成员。注册即可获得查询级 MCP 令牌，随时可以接自己的 AI 客户端。',
  },
  {
    title: '② 在数据中心看数据',
    body: '「数据中心」按彩种列出全部历史开奖：号码分布、频次与遗漏、走势图，以及指定期号的'
      + '奖级与中奖地区分布。数据每天自动采集入库，也可在后台手动触发。',
  },
  {
    title: '③ 跑一次预测，或接进 MCP',
    body: '「预测」页用贝叶斯、马尔可夫、LSTM 三种模型融合出推荐号码与逐号概率；想要自动化就用'
      + 'MCP 令牌把 AI 客户端接到 /api/mcp。彩票开奖是独立随机事件，输出仅供数据分析与娱乐。',
  },
];

/** 功能地图：每个模块是什么、在哪、点什么。 */
export const HELP_MODULES: HelpModule[] = [
  {
    id: 'data',
    title: '数据中心',
    desc: '按彩种查看历史开奖号码、频次冷热号、遗漏与走势，以及指定期号的奖级与中奖地区。',
    href: '/app/games',
    hrefLabel: '进入数据中心',
    icon: 'data',
  },
  {
    id: 'predict',
    title: '预测',
    desc: '多模型融合出推荐组合与逐号概率；每次运行都会存成快照，可在「预测历史」里回看。',
    href: '/app/games',
    hrefLabel: '去跑一次预测',
    icon: 'model',
  },
  {
    id: 'space',
    title: '个人空间',
    desc: '登录后的工作区：数据中心、预测历史、MCP 令牌。所有数据按人隔离，只有本人可见。',
    href: '/app',
    hrefLabel: '进入个人空间',
    icon: 'space',
  },
  {
    id: 'mcp',
    title: 'MCP 接入',
    desc: '用令牌把 Claude Code / OpenCode / Cursor 等 AI 客户端接进来，让它替你查数据、跑预测。',
    href: '/app/mcp',
    hrefLabel: '生成 MCP 令牌',
    icon: 'mcp',
  },
  {
    id: 'admin',
    title: '管理后台',
    desc: '管理员专用：采集控制与计划、任务中心、数据管理、模型训练、用户与令牌管理、审计日志。',
    href: '/admin',
    hrefLabel: '进入后台',
    icon: 'admin',
  },
  {
    id: 'backup',
    title: '备份与迁移',
    desc: '一键导出/导入开奖数据 ZIP，换机器时把数据整体搬过去；导入只补缺失期号，不覆盖已有数据。',
    href: '/admin/backup',
    hrefLabel: '查看备份',
    icon: 'backup',
  },
];

/** 使用指引：分模块的具体操作说明。 */
export const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'data-guide',
    title: '看数据',
    lead: '开奖数据是所有分析的地基，先把它看明白。',
    entries: [
      {
        title: '选彩种',
        body: '「数据中心」列出全部 8 个彩种（双色球、大乐透、福彩3D、排列3/5、七星彩、快乐8、七乐彩）。'
          + '点进任一彩种就能看到它的历史开奖。',
      },
      {
        title: '号码与概率',
        body: '每个彩种有独立的号码规则（主号个数与区间、是否有特别号），页面上的号码统计、走势图、'
          + '预测结果都按各自规则生成，不会串号。',
      },
      {
        title: '数据更新',
        body: '默认每天 22:00 自动采集当天开奖，23:30 复核一次（只有复核轮次会告警）。'
          + '也可以在后台「采集控制」里手动触发单个彩种或全部彩种。',
      },
    ],
  },
  {
    id: 'predict-guide',
    title: '跑预测',
    lead: '模型给的是概率，不是结果 —— 这是所有分析的前提。',
    entries: [
      {
        title: '模型与权重',
        body: '贝叶斯（历史频次）、马尔可夫（转移概率）、LSTM（序列模式）三种模型融合，'
          + '权重可在后台调整，也可以手动指定。历史记录里能看到每次用的权重。',
      },
      {
        title: '怎么看结果',
        body: '推荐组合给出号码与综合评分，逐号概率给出每个号码的置信度；模型版本之间可以按'
          + 'Brier 校准分排序（越小越准），比单纯看命中个数更可靠。',
      },
      {
        title: '数据不足',
        body: '某个彩种库内不足 10 期数据时预测会明确报错，而不是给一个看起来像样的假结果。',
      },
      {
        title: '免责声明',
        body: '彩票开奖完全随机，任何模型都无法预测下一期。所有输出仅供数据分析与娱乐交流，'
          + '不构成任何投注建议。',
      },
    ],
  },
  {
    id: 'mcp-guide',
    title: '接入 MCP',
    lead: '让 AI 客户端直接查你的数据、调你的模型。',
    entries: [
      {
        title: '取令牌',
        body: '「个人空间 → MCP 令牌」生成。令牌明文只显示一次（服务端只存摘要），默认 90 天过期，'
          + '可自选有效期，随时能吊销。',
      },
      {
        title: '两种级别',
        body: '查询级令牌（所有账号都有）只能调 5 个只读工具：查彩种、查开奖、查详情、频次分析、预测。'
          + '管理级令牌（仅管理员可申请）额外能触发采集、查看采集任务、推送企业微信。',
      },
      {
        title: '接上客户端',
        body: '在客户端配置里填 http://<站点>/api/mcp，并把令牌放进 Authorization: Bearer 头。'
          + '项目根目录的 .mcp.json 已经写好示例，OpenCode / Claude Code 在本目录内自动识别。',
      },
      {
        title: '安全边界',
        body: '账号的创建、删除、角色变更、重置密码**不通过 MCP 提供**，只在网页后台操作。'
          + '管理员重置密码时，该用户的 MCP 令牌会一并吊销。',
      },
    ],
  },
  {
    id: 'account-guide',
    title: '账号与权限',
    lead: '谁能看到什么、能做什么。',
    entries: [
      {
        title: '两种角色',
        body: '普通成员只能访问个人空间（自己的数据、预测历史、令牌）；管理员额外能进后台'
          + '（采集、训练、用户与令牌管理、审计、备份）。',
      },
      {
        title: '数据隔离',
        body: '预测历史、令牌、模型实验记录都按人隔离，只有本人可见；管理员在后台能看到用户的'
          + '令牌列表（用于泄露时紧急吊销），但看不到令牌明文。',
      },
      {
        title: '操作留痕',
        body: '后台的关键操作（改角色、删用户、重置密码、生成/吊销令牌、导入备份、启动训练）'
          + '都会写进审计日志，可在「审计日志」页按动作与操作人筛选。',
      },
    ],
  },
];
