'use client';

import { useCallback, useState, type KeyboardEvent } from 'react';
import type { AnalysisResult } from '../lib/analysis';
import {
  ANALYSIS_TAB_KEYS,
  ANALYSIS_TAB_LABELS,
  type AnalysisTabKey,
} from '../lib/analysis-tabs';
import FrequencyTab from '../game/[code]/numbers/tabs/FrequencyTab';
import OmissionTab from '../game/[code]/numbers/tabs/OmissionTab';
import StructureTab from '../game/[code]/numbers/tabs/StructureTab';
import ZonesTab from '../game/[code]/numbers/tabs/ZonesTab';
import TrendsTab from '../game/[code]/numbers/tabs/TrendsTab';
import TailsTab from '../game/[code]/numbers/tabs/TailsTab';

/**
 * 6 维度分析导航。
 *
 * 交互约定：
 *   · 切换维度**不重新请求**页面 —— 只切本地 state，六个维度的数据早就一次性
 *     传过来了（它们来自同一个聚合查询）。
 *   · 但地址栏要跟着变（`?tab=tails`），这样能把「尾数维度」这一屏直接发给别人。
 *     用 `history.replaceState` 而不是 `router.push`：后者会触发一次导航，
 *     换来一次白屏与重新渲染，正好违背「要即时」的要求。
 *   · 初始维度由服务端读 `?tab=` 传入（`initialTab`），所以首屏就是对的，
 *     不会出现「先渲染频次、再跳到尾数」的闪动。
 *   · 方向键 / Home / End 在 tablist 内切换，符合 WAI-ARIA tabs 模式。
 */

export const TAB_KEYS = ANALYSIS_TAB_KEYS;
export type TabKey = AnalysisTabKey;

interface AnalysisTabsProps {
  data: AnalysisResult;
  initialTab?: TabKey;
}

/** 只改地址栏，不产生导航；保留 Next 自己的 history.state 以免打断路由状态。 */
function syncUrl(tab: TabKey): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
}

export default function AnalysisTabs({ data, initialTab = 'frequency' }: AnalysisTabsProps) {
  const [active, setActive] = useState<TabKey>(initialTab);

  const select = useCallback((tab: TabKey) => {
    setActive(tab);
    syncUrl(tab);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TAB_KEYS.indexOf(active);
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % TAB_KEYS.length;
        break;
      case 'ArrowLeft':
        nextIndex = (index - 1 + TAB_KEYS.length) % TAB_KEYS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = TAB_KEYS.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    // noUncheckedIndexedAccess 下数组下标可能为 undefined；这里索引由取模保证合法
    const nextKey = TAB_KEYS[nextIndex] ?? TAB_KEYS[0];
    select(nextKey);
    document.getElementById(`analysis-tab-${nextKey}`)?.focus();
  };

  return (
    <>
      <div
        className="analysis-tabs"
        role="tablist"
        aria-label="分析维度"
        onKeyDown={handleKeyDown}
      >
        {TAB_KEYS.map((key) => {
          const isActive = active === key;
          return (
            <button
              key={key}
              id={`analysis-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls="analysis-panel"
              // roving tabindex：Tab 键只停在当前维度上，方向键在组内移动
              tabIndex={isActive ? 0 : -1}
              className={isActive ? 'active' : ''}
              onClick={() => select(key)}
            >
              {ANALYSIS_TAB_LABELS[key]}
            </button>
          );
        })}
      </div>
      <div
        id="analysis-panel"
        role="tabpanel"
        aria-labelledby={`analysis-tab-${active}`}
        data-tab={active}
      >
        {active === 'frequency' && <FrequencyTab data={data.frequency} />}
        {active === 'omission'  && <OmissionTab  data={data.omission} />}
        {active === 'structure' && <StructureTab data={data.structure} />}
        {active === 'zones'     && <ZonesTab     data={data.zones} />}
        {active === 'trends'    && <TrendsTab    data={data.trends} />}
        {active === 'tails'     && <TailsTab     data={data.tails} />}
      </div>
    </>
  );
}
