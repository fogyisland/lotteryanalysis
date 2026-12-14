/**
 * 号码分析页的 6 个维度（标签文案 + 键名 + 白名单校验）。
 *
 * 为什么单独放一个模块：服务端页面（读 `?tab=` 决定初始维度）与客户端组件
 * （渲染 tablist）都要用这份定义。从 `'use client'` 文件导出常量再被服务端
 * 引用会变成客户端引用，所以定义放在这里，两边都当纯数据用。
 */
export const ANALYSIS_TAB_KEYS = [
  'frequency',
  'omission',
  'structure',
  'zones',
  'trends',
  'tails',
] as const;

export type AnalysisTabKey = (typeof ANALYSIS_TAB_KEYS)[number];

export const ANALYSIS_TAB_LABELS: Record<AnalysisTabKey, string> = {
  frequency: '基础频次',
  omission: '遗漏与周期',
  structure: '数学与结构',
  zones: '区间与位置',
  trends: '动态趋势',
  tails: '尾数维度',
};

/** `?tab=` 只接受白名单值；其余（含数组、空串）都当没传。 */
export function isAnalysisTabKey(value: unknown): value is AnalysisTabKey {
  return typeof value === 'string'
    && (ANALYSIS_TAB_KEYS as readonly string[]).includes(value);
}
