'use client';

import { useState } from 'react';
import type { AnalysisResult } from '../lib/analysis';
import FrequencyTab from '../game/[code]/numbers/tabs/FrequencyTab';
import OmissionTab from '../game/[code]/numbers/tabs/OmissionTab';
import StructureTab from '../game/[code]/numbers/tabs/StructureTab';
import ZonesTab from '../game/[code]/numbers/tabs/ZonesTab';
import TrendsTab from '../game/[code]/numbers/tabs/TrendsTab';
import TailsTab from '../game/[code]/numbers/tabs/TailsTab';

/**
 * 6-tab analysis navigator. Holds local state (no URL routing — user wants
 * tab switches to be instant without page refresh).
 *
 * Imports the tab components itself and switches on the active key. The
 * data prop is JSON-serializable AnalysisResult so it crosses the
 * server→client boundary cleanly.
 *
 * Why `useState` over URL state:
 *   - user explicit: "no refresh"
 *   - tab state isn't shareable / bookmarkable in this iteration
 *   - swapping tabs is a re-render, not a navigation, so we don't need
 *     Next.js's client-side router for it
 */

export const TAB_KEYS = ['frequency', 'omission', 'structure', 'zones', 'trends', 'tails'] as const;
export type TabKey = typeof TAB_KEYS[number];

const TAB_LABELS: Record<TabKey, string> = {
  frequency: '基础频次',
  omission: '遗漏与周期',
  structure: '数学与结构',
  zones: '区间与位置',
  trends: '动态趋势',
  tails: '尾数维度',
};

export default function AnalysisTabs({ data, initialTab = 'frequency' }: {
  data: AnalysisResult;
  initialTab?: TabKey;
}) {
  const [active, setActive] = useState<TabKey>(initialTab);
  return (
    <>
      <div className="analysis-tabs" role="tablist" aria-label="分析维度">
        {TAB_KEYS.map((k) => (
          <button
            key={k}
            id={`analysis-tab-${k}`}
            type="button"
            role="tab"
            aria-selected={active === k}
            aria-controls={`analysis-panel-${k}`}
            className={active === k ? 'active' : ''}
            onClick={() => setActive(k)}
          >
            {TAB_LABELS[k]}
          </button>
        ))}
      </div>
      <div
        id={`analysis-panel-${active}`}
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