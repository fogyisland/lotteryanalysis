'use client';

import { useState } from 'react';
import type { WeightConfig } from './action-types';

const DEFAULT_AMPLITUDE = 0.05;

export default function PredictForm({
  onSubmit,
  loading,
}: {
  onSubmit: (config: WeightConfig) => void;
  loading: boolean;
}) {
  const [mode, setMode] = useState<'manual' | 'adaptive'>('manual');
  const [bayes, setBayes] = useState(0.4);
  const [markov, setMarkov] = useState(0.3);
  const [dl, setDl] = useState(0.3);
  const [temperature, setTemperature] = useState(1.0);
  const [lambdaSmooth, setLambdaSmooth] = useState(0.05);
  const [gamma, setGamma] = useState(2.0);
  const [K, setK] = useState(200);
  const [topN, setTopN] = useState(10);

  const sum = bayes + markov + dl;
  const sumOk = Math.abs(sum - 1) < 0.001;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sumOk) return;
    const config: WeightConfig = {
      mode,
      manual: mode === 'manual' ? { bayes, markov, dl } : undefined,
      adaptive: mode === 'adaptive' ? { gamma, K } : undefined,
      temperature,
      lambdaSmooth,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN,
    };
    onSubmit(config);
  };

  return (
    <form onSubmit={handleSubmit} className="predict-form">
      <label>
        Mode:
        <select value={mode} onChange={(e) => setMode(e.target.value as 'manual' | 'adaptive')}>
          <option value="manual">Manual</option>
          <option value="adaptive">Adaptive (Brier Score 回测)</option>
        </select>
      </label>

      {mode === 'manual' && (
        <>
          <label>
            Bayes weight: {bayes.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={bayes} onChange={(e) => setBayes(Number(e.target.value))} />
          </label>
          <label>
            Markov weight: {markov.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={markov} onChange={(e) => setMarkov(Number(e.target.value))} />
          </label>
          <label>
            DL weight: {dl.toFixed(2)}
            <input type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={dl} onChange={(e) => setDl(Number(e.target.value))} />
          </label>
          <div className="muted">Sum: {sum.toFixed(2)} {sumOk ? '✓' : '✗ (must be 1.00)'}</div>
        </>
      )}

      {mode === 'adaptive' && (
        <>
          <label>
            γ sensitivity: {gamma.toFixed(1)}
            <input type="range" min="0.1" max="10" step="0.1" value={gamma} onChange={(e) => setGamma(Number(e.target.value))} />
          </label>
          <label>
            K lookback: {K}
            <input type="range" min="50" max="500" step="50" value={K} onChange={(e) => setK(Number(e.target.value))} />
          </label>
        </>
      )}

      <label>
        Temperature (softmax T): {temperature.toFixed(2)}
        <input type="range" min="0.1" max="3" step="0.1" value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} />
      </label>
      <label>
        λ uniform smoothing: {lambdaSmooth.toFixed(2)}
        <input type="range" min="0" max="0.5" step="0.01" value={lambdaSmooth} onChange={(e) => setLambdaSmooth(Number(e.target.value))} />
      </label>
      <label>
        Top N: {topN}
        <input type="range" min="1" max="50" step="1" value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
      </label>

      <button type="submit" disabled={loading || !sumOk}>
        {loading ? '计算中...' : 'Predict'}
      </button>
    </form>
  );
}