// 预测页右侧「模型实测」面板的数据形状。
//
// 只放纯类型：服务端页面把数据库与模型文件读出来的结果映射成这些结构，
// 客户端组件（PredictClient / ModelEvalSidebar）只消费、不读库 ——
// 客户端组件不能 import 任何带 node:fs 的模块。

export interface PredictModelOption {
  /** 版本标识（trainingMeta.version；没有元数据的老模型是 'current'）。 */
  version: string;
  /** 展示名：当前模型 / 版本 20261213-185502。 */
  label: string;
  isCurrent: boolean;
  /** model.json 与 weights.bin 是否成对存在；缺失的版本不能选。 */
  available: boolean;
  trainedAt: string | null;
  epochs: number | null;
  trainDraws: number | null;
  /** 评测样本数（已开奖并打分的次数）。 */
  samples: number;
  /** 平均 Brier 校准分（越小越准）；没有概率分布的老记录为 null。 */
  avgBrier: number | null;
  /** 平均主号命中个数。 */
  avgHits: number | null;
  /** 特别号命中次数。 */
  specialHits: number | null;
}

/** 逐期对比里的一格（某版本对某一期的 Top1）。 */
export interface ModelIssueCell {
  version: string;
  label: string;
  numbers: number[];
  special: number[];
  hits: number | null;
  specialHit: boolean | null;
  brier: number | null;
}

/** 逐期对比里的一行（一期）。 */
export interface ModelIssueRow {
  issue: string;
  drawDate: string;
  actualMain: number[];
  actualSpecial: number[];
  cells: ModelIssueCell[];
}
