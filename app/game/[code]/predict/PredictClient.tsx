'use client';

import Link from 'next/link';
import { useState } from 'react';
import PredictForm from './PredictForm';
import PredictOutput from './PredictOutput';
import BaguaPanel from './BaguaPanel';
import ModelEvalSidebar from './ModelEvalSidebar';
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
};

export default function PredictClient({
  gameCode,
  models,
  issues,
}: {
  gameCode: string;
  models: PredictModelOption[];
  issues: ModelIssueRow[];
}) {
  const [tab, setTab] = useState<'ensemble' | 'bagua'>('ensemble');
  const [result, setResult] = useState<PredictResult | null>(null);
  const [historyId, setHistoryId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      const { predictAction } = await import('./actions');
      const res = await predictAction(gameCode as GameCode, config);
      if (res.ok) {
        setResult(res);
        setHistoryId(res.historyId ?? null);
      } else {
        setResult(null);
        setHistoryId(null);
        setError(res.error);
      }
    } catch (e) {
      setResult(null);
      setHistoryId(null);
      setError('请求失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="predict-tabs" role="tablist" aria-label="预测模式">
        <button
          id="predict-tab-ensemble"
          type="button"
          role="tab"
          aria-selected={tab === 'ensemble'}
          aria-controls="predict-panel-ensemble"
          className={`predict-tab ${tab === 'ensemble' ? 'active' : ''}`}
          onClick={() => setTab('ensemble')}
        >
          Ensemble
        </button>
        <button
          id="predict-tab-bagua"
          type="button"
          role="tab"
          aria-selected={tab === 'bagua'}
          aria-controls="predict-panel-bagua"
          className={`predict-tab ${tab === 'bagua' ? 'active' : ''}`}
          onClick={() => setTab('bagua')}
        >
          Bagua
        </button>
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
              {result && <PredictOutput result={result} gameCode={gameCode} />}
              {result && historyId !== null && (
                <p className="predict-history-note">
                  已保存到预测历史 · <Link href={`/app/predictions/${historyId}`}>查看这次结果</Link>
                </p>
              )}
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