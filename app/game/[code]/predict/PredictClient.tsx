'use client';

import { useRef, useState } from 'react';
import { predictAction } from './actions';
import PredictForm from './PredictForm';
import PredictOutput from './PredictOutput';
import BaguaPanel from './BaguaPanel';
import ModelEvalSidebar from './ModelEvalSidebar';
import SavedRunNote from './SavedRunNote';
import type { GameCode } from '../../../lib/games';
import type { WeightConfig, PredictResult } from './action-types';
import type { ModelIssueRow, PredictModelOption } from './model-eval-types';

const ERROR_MESSAGES: Record<string, string> = {
  invalid_weights: '权重之和必须为 1.00',
  invalid_params: '参数无效',
  db_error: '数据库错误，请稍后重试',
  engine_error: '计算失败，请稍后重试',
  no_model: '模型未加载',
  compute_timeout: '计算超时',
  all_providers_failed: '所有模型均失败',
  rate_limited: '请求太频繁了，请稍等一会儿再试',
};

type TabKey = 'ensemble' | 'bagua';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'ensemble', label: '融合模型' },
  { key: 'bagua', label: '八卦选号' },
];

/** 把当前选项卡同步到地址栏（?tab=bagua），支持分享 / 刷新保留 / 后退。 */
function syncTabUrl(tab: TabKey): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (tab === 'ensemble') url.searchParams.delete('tab');
  else url.searchParams.set('tab', tab);
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
}

export default function PredictClient({
  gameCode,
  models,
  issues,
  initialTab = 'ensemble',
}: {
  gameCode: string;
  models: PredictModelOption[];
  issues: ModelIssueRow[];
  initialTab?: TabKey;
}) {
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [result, setResult] = useState<PredictResult | null>(null);
  const [historyId, setHistoryId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ ensemble: null, bagua: null });

  // 默认用当前模型；当前模型缺失时退到第一个产物完整的版本。
  const initialModelVersion =
    models.find((model) => model.isCurrent && model.available)?.version
    ?? models.find((model) => model.available)?.version
    ?? null;
  const [modelVersion, setModelVersion] = useState<string | null>(initialModelVersion);

  const handlePredict = async (config: WeightConfig) => {
    setLoading(true);
    setError(null);
    try {
      // 静态导入即可：'use server' 模块在客户端只有一个极小的 stub，真正的逻辑
      // 在服务端。动态 import 只会让第一次点击多一次网络往返，没有分包收益。
      const res = await predictAction(gameCode as GameCode, config);
      if (res.ok) {
        setResult(res);
        setHistoryId(res.historyId ?? null);
      } else {
        setResult(null);
        setHistoryId(null);
        setError(res.error);
      }
    } catch (error) {
      // 异常（网络断开、Server Action 抛错）不能只显示一句「请求失败」就没了：
      // 运维在浏览器控制台里至少要能看到原始错误。
      console.error('[predict] 预测请求失败：', error);
      setResult(null);
      setHistoryId(null);
      setError('请求失败');
    } finally {
      setLoading(false);
    }
  };

  /**
   * 选项卡的键盘行为（WAI-ARIA tabs 模式）：左右方向键切换、Home/End 跳到
   * 首尾。早先只能点 —— 键盘用户按 Tab 进来后无法在两组之间切换。
   */
  const selectTab = (next: TabKey) => {
    setTab(next);
    syncTabUrl(next);
    tabRefs.current[next]?.focus();
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: TabKey) => {
    const index = TABS.findIndex((t) => t.key === current);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const next = TABS[(index + delta + TABS.length) % TABS.length]!;
      selectTab(next.key);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      selectTab(event.key === 'Home' ? TABS[0]!.key : TABS[TABS.length - 1]!.key);
    }
  };

  return (
    <>
      <div className="predict-tabs" role="tablist" aria-label="预测模式">
        {TABS.map((entry) => {
          const active = tab === entry.key;
          return (
            <button
              key={entry.key}
              ref={(node) => { tabRefs.current[entry.key] = node; }}
              id={`predict-tab-${entry.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              // 只有一个可选项参与 Tab 序列（roving tabindex）。
              tabIndex={active ? 0 : -1}
              aria-controls={`predict-panel-${entry.key}`}
              className={`predict-tab ${active ? 'active' : ''}`}
              onClick={() => {
                setTab(entry.key);
                syncTabUrl(entry.key);
              }}
              onKeyDown={(event) => onTabKeyDown(event, entry.key)}
            >
              {entry.label}
            </button>
          );
        })}
      </div>

      {tab === 'ensemble' && (
        <div id="predict-panel-ensemble" role="tabpanel" aria-labelledby="predict-tab-ensemble">
          <div className="predict-workspace">
            <div className="predict-main">
              <PredictForm
                gameCode={gameCode}
                onSubmit={handlePredict}
                loading={loading}
                models={models}
                modelVersion={modelVersion}
                onModelVersionChange={setModelVersion}
              />
              {error && <div className="predict-error" role="alert">错误: {ERROR_MESSAGES[error] ?? error}</div>}
              {/*
                结果播报：结果区是结构复杂的表格，直接给它 aria-live 会把
                每一格都念出来。这里放一条短播报，说明「算完了、有几组」，
                用户再自己去读表格。
              */}
              <p className="sr-only" role="status">
                {result
                  ? `已生成推荐组合，共 ${result.topCombinations.length} 组${result.target ? `，目标期号 ${result.target.issue}` : ''}`
                  : ''}
              </p>
              {result && <PredictOutput result={result} gameCode={gameCode} />}
              {result && historyId !== null && <SavedRunNote historyId={historyId} />}
            </div>
            <ModelEvalSidebar
              models={models}
              issues={issues}
              selected={modelVersion}
              onSelect={setModelVersion}
            />
          </div>
        </div>
      )}

      {tab === 'bagua' && (
        <div id="predict-panel-bagua" role="tabpanel" aria-labelledby="predict-tab-bagua">
          <BaguaPanel gameCode={gameCode} />
        </div>
      )}
    </>
  );
}