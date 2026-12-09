'use client';

import { useState } from 'react';
import PredictForm from './PredictForm';
import PredictOutput from './PredictOutput';
import BaguaPanel from './BaguaPanel';
import type { GameCode } from '../../../lib/games';
import type { WeightConfig, PredictResult } from './action-types';

const ERROR_MESSAGES: Record<string, string> = {
  invalid_weights: '权重之和必须为 1.00',
  invalid_params: '参数无效',
  db_error: '数据库错误，请稍后重试',
  engine_error: '计算失败，请稍后重试',
  no_model: '模型未加载',
  compute_timeout: '计算超时',
  all_providers_failed: '所有模型均失败',
};

export default function PredictClient({ gameCode }: { gameCode: string }) {
  const [tab, setTab] = useState<'ensemble' | 'bagua'>('ensemble');
  const [result, setResult] = useState<PredictResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePredict = async (config: WeightConfig) => {
    setLoading(true);
    setError(null);
    try {
      const { predictAction } = await import('./actions');
      const res = await predictAction(gameCode as GameCode, config);
      if (res.ok) {
        setResult(res);
      } else {
        setError(res.error);
      }
    } catch (e) {
      setError('请求失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="predict-tabs">
        <button
          className={`predict-tab ${tab === 'ensemble' ? 'active' : ''}`}
          onClick={() => setTab('ensemble')}
        >
          Ensemble
        </button>
        <button
          className={`predict-tab ${tab === 'bagua' ? 'active' : ''}`}
          onClick={() => setTab('bagua')}
        >
          Bagua
        </button>
      </div>

      {tab === 'ensemble' && (
        <>
          <PredictForm gameCode={gameCode} onSubmit={handlePredict} loading={loading} />
          {error && <div className="predict-error">错误: {ERROR_MESSAGES[error] ?? error}</div>}
          {result && <PredictOutput result={result} gameCode={gameCode} />}
        </>
      )}

      {tab === 'bagua' && <BaguaPanel gameCode={gameCode} />}
    </>
  );
}