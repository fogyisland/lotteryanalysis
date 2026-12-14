'use client';

import type { ModelIssueRow, PredictModelOption } from './model-eval-types';

function formatBrier(value: number | null): string {
  return value === null ? '—' : value.toFixed(4);
}

function formatHits(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

function formatTime(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false });
}

/** 号码补齐宽度：两位数彩种补到 2 位，0 起算的数字型彩种保持 1 位。 */
function formatNumbers(numbers: number[]): string {
  if (numbers.length === 0) return '—';
  const width = numbers.some((num) => num >= 10) ? 2 : 1;
  return numbers.map((num) => String(num).padStart(width, '0')).join(' ');
}

interface ModelEvalSidebarProps {
  models: PredictModelOption[];
  issues: ModelIssueRow[];
  selected: string | null;
  onSelect: (version: string) => void;
}

/**
 * 预测页右侧栏：选择本次使用的模型版本 + 展示各版本最近一期的实测结果。
 *
 * 数据全部由服务端页面查好传进来（DB 查询 + 模型文件元数据），这里只负责
 * 呈现与选择 —— 客户端组件不能读 fs / 数据库。
 */
export default function ModelEvalSidebar({
  models,
  issues,
  selected,
  onSelect,
}: ModelEvalSidebarProps) {
  const latest = issues[0] ?? null;
  // 所选版本自己的最近 10 期记录（issues 已按“新的在前”排序）。
  const selectedHistory = selected
    ? issues
        .slice(0, 10)
        .map((row) => ({ row, cell: row.cells.find((cell) => cell.version === selected) }))
        .filter((entry): entry is { row: ModelIssueRow; cell: ModelIssueRow['cells'][number] } =>
          Boolean(entry.cell),
        )
    : [];

  return (
    <aside className="predict-sidebar" aria-label="模型实测">
      <section className="model-eval-card">
        <h3>选择预测模型</h3>
        <p className="model-eval-note">
          深度学习通道使用选中的版本；贝叶斯与马尔可夫分支不变。
          <strong>命中与 Brier 只说明这些历史样本上的表现，不代表中奖概率</strong>
          —— 每期开奖独立随机。
        </p>

        {models.length === 0 ? (
          <p className="model-eval-empty">
            还没有可用模型。先到后台「模型训练」训练一次，回来才能选择版本。
          </p>
        ) : (
          <div className="model-eval-list">
            {models.map((model) => (
              <button
                key={model.version}
                type="button"
                className={`model-eval-item${selected === model.version ? ' selected' : ''}`}
                aria-pressed={selected === model.version}
                disabled={!model.available}
                onClick={() => onSelect(model.version)}
              >
                <span className="model-eval-head">
                  <span>{model.label}</span>
                  <span className="model-eval-badges">
                    {model.isCurrent && <span className="latest-pill">当前</span>}
                    {!model.available && <span className="model-eval-warn">权重缺失</span>}
                  </span>
                </span>
                <span className="model-eval-stats">
                  <span>样本 <strong>{model.samples}</strong></span>
                  <span>Brier <strong>{formatBrier(model.avgBrier)}</strong></span>
                  <span>平均命中 <strong>{formatHits(model.avgHits)}</strong></span>
                  <span>特别号 <strong>{model.specialHits ?? 0}</strong></span>
                </span>
                <span className="model-eval-meta">
                  {model.epochs !== null ? `${model.epochs} 轮` : '轮数未知'}
                  {model.trainDraws !== null
                    ? ` · 训练 ${model.trainDraws.toLocaleString('zh-CN')} 期`
                    : ''}
                  {model.trainedAt ? ` · ${formatTime(model.trainedAt)}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="model-eval-card">
        <h3>最近一期各版本预测</h3>
        {latest ? (
          <>
            <p className="model-eval-note">
              第 {latest.issue} 期{latest.drawDate ? `（${latest.drawDate}）` : ''}
              {latest.actualMain.length > 0 ? (
                <>
                  · 实际开奖
                  <span className="model-eval-numbers"> {formatNumbers(latest.actualMain)}</span>
                  {latest.actualSpecial.length > 0 && (
                    <span className="model-eval-numbers">
                      {' + '}
                      {formatNumbers(latest.actualSpecial)}
                    </span>
                  )}
                </>
              ) : (
                ' · 这一期还没开奖'
              )}
            </p>
            <div className="model-eval-combos">
              {latest.cells.map((cell) => (
                <div
                  key={cell.version}
                  className={`model-eval-combo${selected === cell.version ? ' selected' : ''}`}
                >
                  <span className="model-eval-combo-label">{cell.label}</span>
                  <span className="model-eval-numbers">{formatNumbers(cell.numbers)}</span>
                  <span
                    className={
                      cell.hits !== null && cell.hits >= 2
                        ? 'model-eval-hits hit'
                        : 'model-eval-hits'
                    }
                  >
                    {cell.hits === null ? '待开奖' : `命中 ${cell.hits}`}
                    {cell.specialHit === null ? '' : cell.specialHit ? ' · 特别号中' : ' · 特别号未中'}
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="model-eval-empty">
            还没有评测记录。训练后先生成一次号码分析，等那一期开奖（或采集完成）
            后，各版本会自动补分并显示在这里。
          </p>
        )}
      </section>

      <section className="model-eval-card">
        <h3>所选版本近 10 期</h3>
        {selectedHistory.length === 0 ? (
          <p className="model-eval-empty">这个版本还没有逐期记录。</p>
        ) : (
          <div className="model-eval-combos">
            {selectedHistory.map(({ row, cell }) => (
              <div className="model-eval-combo" key={row.issue}>
                <span className="model-eval-combo-label">
                  第 {row.issue} 期
                  {row.actualMain.length === 0 ? ' · 待开奖' : ''}
                </span>
                <span className="model-eval-numbers">{formatNumbers(cell.numbers)}</span>
                <span
                  className={
                    cell.hits !== null && cell.hits >= 2
                      ? 'model-eval-hits hit'
                      : 'model-eval-hits'
                  }
                >
                  {cell.hits === null ? '待开奖' : `命中 ${cell.hits}`}
                  {cell.specialHit === null ? '' : cell.specialHit ? ' · 特别号中' : ' · 特别号未中'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </aside>
  );
}
