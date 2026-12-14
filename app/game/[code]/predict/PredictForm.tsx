'use client';

import { useState } from 'react';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import { binomial } from '../../../../src/lib/predict/compound';
import { getSpecialLabel, type GameCode } from '../../../lib/games';
import type { WeightConfig } from './action-types';
import type { PredictModelOption } from './model-eval-types';

const DEFAULT_AMPLITUDE = 0.05;

export default function PredictForm({
  gameCode,
  onSubmit,
  loading,
  models,
  modelVersion,
  onModelVersionChange,
}: {
  gameCode: string;
  onSubmit: (config: WeightConfig) => void;
  loading: boolean;
  models: PredictModelOption[];
  modelVersion: string | null;
  onModelVersionChange: (version: string) => void;
}) {
  const meta = GAME_META[gameCode as GameCode];
  const specialLabel = getSpecialLabel(gameCode);
  const hasSpecial = Boolean(meta?.specialPick && meta.specialMax !== null);

  const [mode, setMode] = useState<'manual' | 'adaptive'>('manual');
  const [bayes, setBayes] = useState(0.4);
  const [markov, setMarkov] = useState(0.3);
  const [dl, setDl] = useState(0.3);
  const [temperature, setTemperature] = useState(1.0);
  const [lambdaSmooth, setLambdaSmooth] = useState(0.05);
  const [gamma, setGamma] = useState(2.0);
  const [K, setK] = useState(200);
  const [topN, setTopN] = useState(10);
  const [mainExtra, setMainExtra] = useState(0);
  const [specialExtra, setSpecialExtra] = useState(0);

  const sum = bayes + markov + dl;
  const sumOk = Math.abs(sum - 1) < 0.001;

  // 选中的版本必须仍在列表里且产物完整；否则退回「当前模型 / 第一个可用版本」。
  // 重训后页面没刷新、旧版本被清掉时，这条兜底能避免提交一个不存在的版本。
  const selectableModels = models.filter((model) => model.available);
  const effectiveModelVersion =
    modelVersion !== null && selectableModels.some((model) => model.version === modelVersion)
      ? modelVersion
      : selectableModels.find((model) => model.isCurrent)?.version
        ?? selectableModels[0]?.version
        ?? null;

  const mainCount = (meta?.mainPick ?? 0) + mainExtra;
  const specialCount = hasSpecial ? (meta?.specialPick ?? 0) + specialExtra : 0;
  const betCount = meta
    ? binomial(mainCount, meta.mainPick) * (hasSpecial ? binomial(specialCount, meta.specialPick ?? 0) : 1)
    : 0;
  const shape = hasSpecial ? `${mainCount}+${specialCount}` : `${mainCount}`;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sumOk || !meta) return;
    const config: WeightConfig = {
      mode,
      manual: mode === 'manual' ? { bayes, markov, dl } : undefined,
      adaptive: mode === 'adaptive' ? { gamma, K } : undefined,
      temperature,
      lambdaSmooth,
      ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
      topN,
      compound: { mainExtra, specialExtra: hasSpecial ? specialExtra : 0 },
      ...(effectiveModelVersion ? { modelVersion: effectiveModelVersion } : {}),
    };
    onSubmit(config);
  };

  return (
    <form onSubmit={handleSubmit} className="predict-form">
      <label>
        权重策略
        <select value={mode} onChange={(e) => setMode(e.target.value as 'manual' | 'adaptive')}>
          <option value="manual">手动调整</option>
          <option value="adaptive">自适应回测</option>
        </select>
        <span className="field-hint">选择不同算法权重的计算方式。</span>
      </label>

      <label>
        深度学习模型
        <select
          value={effectiveModelVersion ?? ''}
          onChange={(e) => onModelVersionChange(e.target.value)}
          disabled={selectableModels.length === 0}
        >
          {selectableModels.length === 0 ? (
            <option value="">未训练（深度学习按均匀分布参与）</option>
          ) : (
            selectableModels.map((model) => (
              <option key={model.version} value={model.version}>
                {model.label}
                {model.isCurrent ? '（当前）' : ''}
                {model.samples > 0 ? ` · ${model.samples} 样本` : ''}
              </option>
            ))
          )}
        </select>
        <span className="field-hint">
          只影响深度学习分支。历史版本的实测数据在右侧栏，Brier 越小校准越好。
        </span>
      </label>

      {mode === 'manual' && (
        <fieldset className="predict-fieldset">
          <legend>模型权重</legend>
          <label>
            贝叶斯 <output>{bayes.toFixed(2)}</output>
            <input
              type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={bayes}
              aria-label="贝叶斯权重" aria-valuetext={bayes.toFixed(2)}
              onChange={(e) => setBayes(Number(e.target.value))}
            />
          </label>
          <label>
            马尔可夫 <output>{markov.toFixed(2)}</output>
            <input
              type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={markov}
              aria-label="马尔可夫权重" aria-valuetext={markov.toFixed(2)}
              onChange={(e) => setMarkov(Number(e.target.value))}
            />
          </label>
          <label className="wide-field">
            深度学习 <output>{dl.toFixed(2)}</output>
            <input
              type="range" min="0" max="1" step={DEFAULT_AMPLITUDE} value={dl}
              aria-label="深度学习权重" aria-valuetext={dl.toFixed(2)}
              onChange={(e) => setDl(Number(e.target.value))}
            />
          </label>
          <p className={sumOk ? 'weight-status' : 'weight-status invalid'} role="status">
            权重合计 {sum.toFixed(2)} {sumOk ? '· 可生成' : '· 请调整至 1.00'}
          </p>
        </fieldset>
      )}

      {mode === 'adaptive' && (
        <fieldset className="predict-fieldset">
          <legend>回测设置</legend>
          <label>
            调整灵敏度 <output>{gamma.toFixed(1)}</output>
            <input
              type="range" min="0.1" max="10" step="0.1" value={gamma}
              aria-label="调整灵敏度" aria-valuetext={`${gamma.toFixed(1)}（越大越偏向近期）`}
              onChange={(e) => setGamma(Number(e.target.value))}
            />
          </label>
          <label>
            回看期数 <output>{K}</output>
            <input
              type="range" min="50" max="500" step="50" value={K}
              aria-label="回看期数" aria-valuetext={`${K} 期`}
              onChange={(e) => setK(Number(e.target.value))}
            />
          </label>
        </fieldset>
      )}

      <fieldset className="predict-fieldset">
        <legend>复式设置</legend>
        <label>
          主号加号 <output>+{mainExtra}</output>
          <select value={mainExtra} onChange={(e) => setMainExtra(Number(e.target.value))}>
            {[0, 1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>+{n}（{(meta?.mainPick ?? 0) + n} 个主号）</option>
            ))}
          </select>
        </label>
        {hasSpecial && (
          <label className="wide-field">
            {specialLabel}加号 <output>+{specialExtra}</output>
            <select value={specialExtra} onChange={(e) => setSpecialExtra(Number(e.target.value))}>
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>+{n}（{(meta?.specialPick ?? 0) + n} 个{specialLabel}）</option>
              ))}
            </select>
          </label>
        )}
        <p className="weight-status" role="status">
          复式形态 {shape} · 展开 {betCount} 注
          {mainExtra + specialExtra === 0 ? ' · 当前为单式' : ''}
        </p>
        <p className="field-hint">
          复式按组合数展开：主号 C({mainCount},{meta?.mainPick ?? 0}){hasSpecial ? ` × ${specialLabel} C(${specialCount},${meta?.specialPick ?? 0})` : ''} = {betCount} 注。
        </p>
      </fieldset>

      <details className="advanced-options">
        <summary>高级参数</summary>
        <label>
          温度平滑 <output>{temperature.toFixed(2)}</output>
          <input
            type="range" min="0.1" max="3" step="0.1" value={temperature}
            aria-label="温度平滑" aria-valuetext={temperature.toFixed(2)}
            onChange={(e) => setTemperature(Number(e.target.value))}
          />
        </label>
        <label>
          均匀平滑 <output>{lambdaSmooth.toFixed(2)}</output>
          <input
            type="range" min="0" max="0.5" step="0.01" value={lambdaSmooth}
            aria-label="均匀平滑" aria-valuetext={lambdaSmooth.toFixed(2)}
            onChange={(e) => setLambdaSmooth(Number(e.target.value))}
          />
        </label>
        <label>
          推荐组合数 <output>{topN}</output>
          <input
            type="range" min="1" max="50" step="1" value={topN}
            aria-label="推荐组合数" aria-valuetext={`${topN} 组`}
            onChange={(e) => setTopN(Number(e.target.value))}
          />
        </label>
      </details>

      <button type="submit" className="predict-submit" disabled={loading || !sumOk || !meta}>
        {loading ? (
          <>
            <span className="spinner" aria-hidden="true" />正在计算…
          </>
        ) : '生成号码分析'}
      </button>
    </form>
  );
}
