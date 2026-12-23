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

/**
 * 号码球。
 *
 * 为什么不能用纯文本：预测页左侧的「排序靠前的组合」用红球 + 蓝球展示，
 * 右侧实测栏却是「10 13 14 18 19 30」这样的纯文本 —— 同一屏里两种写法，
 * 号码大小、是否命中都得靠眼睛比对文本，很容易看错。
 *
 * 这里统一成球：主号红球、特别号（蓝球 / 后区）小球；
 * 命中的号码加 `ball-hit` 描边（描边而不是改底色，避免和红/蓝配色打架）。
 */
function NumberBalls({
  numbers,
  special,
  hitNumbers,
  hitSpecial,
}: {
  numbers: number[];
  special?: number[];
  /** 需要描边高亮的号码（通常是当期实际开出的号码）。 */
  hitNumbers?: number[];
  hitSpecial?: number[];
}) {
  const specialNumbers = special ?? [];
  if (numbers.length === 0 && specialNumbers.length === 0) {
    return <span className="model-eval-numbers">—</span>;
  }
  const width = numbers.some((num) => num >= 10) || specialNumbers.some((num) => num >= 10) ? 2 : 1;
  const pad = (num: number): string => String(num).padStart(width, '0');
  return (
    <span className="model-eval-balls">
      {numbers.map((num, idx) => (
        <span
          key={`m-${idx}-${num}`}
          className={`ball ball-sm${hitNumbers?.includes(num) ? ' ball-hit' : ''}`}
        >
          {pad(num)}
        </span>
      ))}
      {specialNumbers.length > 0 && (
        <>
          <span className="combo-plus" aria-hidden="true">+</span>
          {specialNumbers.map((num, idx) => (
            <span
              key={`s-${idx}-${num}`}
              className={`ball ball-sm special${hitSpecial?.includes(num) ? ' ball-hit' : ''}`}
            >
              {pad(num)}
            </span>
          ))}
        </>
      )}
    </span>
  );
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
  // 先按版本过滤再截 10 期：若先截 10 期再过滤，这个版本缺席的那几期会把
  // 名额占掉，标题写「近 10 期」却只显示五六行。
  const selectedHistory = selected
    ? issues
        .map((row) => ({ row, cell: row.cells.find((cell) => cell.version === selected) }))
        .filter((entry): entry is { row: ModelIssueRow; cell: ModelIssueRow['cells'][number] } =>
          Boolean(entry.cell),
        )
        .slice(0, 10)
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
                  <NumberBalls
                    numbers={latest.actualMain}
                    special={latest.actualSpecial}
                  />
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
                  <NumberBalls
                    numbers={cell.numbers}
                    special={cell.special}
                    hitNumbers={latest.actualMain}
                    hitSpecial={latest.actualSpecial}
                  />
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
                <NumberBalls
                  numbers={cell.numbers}
                  special={cell.special}
                  hitNumbers={row.actualMain}
                  hitSpecial={row.actualSpecial}
                />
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
