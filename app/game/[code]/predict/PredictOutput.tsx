'use client';

import { useState } from 'react';
import type { PredictResult } from './action-types';
import { getSpecialLabel, type GameCode } from '../../../lib/games';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function pct(part: number, total: number): string {
  if (total <= 0) return '-';
  return `${((part / total) * 100).toFixed(1)}%`;
}

export default function PredictOutput({
  result,
  gameCode,
}: {
  result: PredictResult;
  gameCode: string;
}) {
  const [copied, setCopied] = useState(false);

  // 单号评分：用 min/max 归一化，保证分数普遍偏低时仍有可见的强弱对比。
  const numberScores = result.perNumberScores.map((s) => s.score);
  const minNumberScore = Math.min(...numberScores);
  const maxNumberScore = Math.max(...numberScores);
  const numberSpan = maxNumberScore - minNumberScore;

  // 组合分数通常为负（对数值求和），不能直接用「分数 / 最大值」。
  // 这里按分数区间线性映射：排名第一的组合满格，最后一名保留最小可见宽度。
  const comboScore = result.topCombinations.map((c) => c.finalScore);
  const minComboScore = Math.min(...comboScore);
  const maxComboScore = Math.max(...comboScore);
  const comboSpan = maxComboScore - minComboScore;

  const special = result.special;
  const specialLabel = special?.label ?? getSpecialLabel(gameCode);

  const specialScores = special ? special.perNumberScores.map((s) => s.score) : [];
  const specialMinScore = specialScores.length > 0 ? Math.min(...specialScores) : 0;
  const specialMaxScore = specialScores.length > 0 ? Math.max(...specialScores) : 0;
  const specialSpan = specialMaxScore - specialMinScore;

  const copyText = async () => {
    const disclaimer = '本页面为历史数据统计实验，不代表未来开奖结果，请理性参与。\n\n';
    const combos = result.topCombinations
      .map((c, i) => {
        const main = c.combo.map(pad).join(' ');
        const specialSuffix = c.special && c.special.length > 0
          ? ` + ${specialLabel} ${c.special.map(pad).join(' ')}`
          : '';
        return `${i + 1}. ${main}${specialSuffix}`;
      })
      .join('\n');

    const compounds = result.compoundTickets.length > 0
      ? '\n\n复式：\n' + result.compoundTickets
        .map((t) => {
          const main = t.main.map(pad).join(' ');
          const specialSuffix = t.special.length > 0 ? ` + ${specialLabel} ${t.special.map(pad).join(' ')}` : '';
          return `${t.main.length}${t.special.length > 0 ? `+${t.special.length}` : ''}（${t.betCount} 注）：${main}${specialSuffix}`;
        })
        .join('\n')
      : '';

    const text = disclaimer + combos + compounds;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (!ok) throw new Error('execCommand copy failed');
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="predict-result">
      {result.target && (
        <div className="predict-target">
          <span className="predict-target-label">预测目标</span>
          <strong className="predict-target-issue">第 {result.target.issue} 期</strong>
          <span className="predict-target-date">预计 {result.target.drawDate} 开奖</span>
          {result.target.latestIssue && (
            <span className="predict-target-base">
              （基于库内最新一期 第 {result.target.latestIssue} 期推算）
            </span>
          )}
        </div>
      )}

      <div className="predict-meta">
        <span>算法版本：贝叶斯 {result.providerVersions.bayes} · 马尔可夫 {result.providerVersions.markov} · 深度学习 {result.providerVersions.dl}</span>
        <span>实际权重：{result.weightsUsed.bayes.toFixed(2)} / {result.weightsUsed.markov.toFixed(2)} / {result.weightsUsed.dl.toFixed(2)}</span>
        {special && (
          <span>
            {special.label}权重：贝叶斯 {special.weightsUsed.bayes.toFixed(2)} · 马尔可夫 {special.weightsUsed.markov.toFixed(2)}
            {special.weightsUsed.dl !== undefined
              ? ` · 深度学习 ${special.weightsUsed.dl.toFixed(2)}`
              : '（该区尚无独立模型，两路融合）'}
          </span>
        )}
        {result.expectedHits !== undefined && (
          <span title="按模型给的每号概率算，这一注平均能命中几个号（括号里是随机选的基准）">
            期望命中 {result.expectedHits.toFixed(2)} 个
            {result.expectedHitsBaseline !== undefined
              && `（随机基准 ${result.expectedHitsBaseline.toFixed(2)}，差值 ${result.expectedHits - result.expectedHitsBaseline >= 0 ? '+' : ''}${(result.expectedHits - result.expectedHitsBaseline).toFixed(2)}）`}
          </span>
        )}
        {result.shrinkageUsed !== undefined && (
          <span title="按历史 walk-forward 校准回归自动确定的向均匀基准收缩比例（越大表示历史信号越弱、越接近随机基准）">
            均匀收缩：{(result.shrinkageUsed * 100).toFixed(0)}%
            {result.shrinkageUsed >= 0.85 ? '（历史接近均匀）' : ''}
          </span>
        )}
        {result.rewardPenaltyUsed && (
          <span title="只用历史数据的滚动回测残差（实际开出 − 基线预测）给号码加减分">
            回测奖惩：{result.rewardPenaltyUsed.applied
              ? `已启用（回看 ${result.rewardPenaltyUsed.lookback} 期 · 奖励 ${result.rewardPenaltyUsed.reward.toFixed(2)} / 惩罚 ${result.rewardPenaltyUsed.penalty.toFixed(2)}）`
              : result.rewardPenaltyUsed.enabled ? '已跳过' : '未启用（默认关闭）'}
          </span>
        )}
        {result.playMode && (
          <span>
            玩法：{result.playMode === 'straight' ? '直选（按位，排列一致才算中）' : '组选（不分位）'}
          </span>
        )}
        {result.dlModel ? (
          <span title="本次预测使用的深度学习模型，及其训练出处">
            深度学习模型：{result.dlModel.version}
            （{result.dlModel.epochs} 轮
            {result.dlModel.trainDraws !== null ? ` · 训练 ${result.dlModel.trainDraws.toLocaleString('zh-CN')} 期` : ''}
            {result.dlModel.finalLoss !== null ? ` · loss ${result.dlModel.finalLoss.toFixed(4)}` : ''}
            {result.dlModel.dataSnapshot ? ` · 数据到 ${result.dlModel.dataSnapshot.split('@')[0]} 期` : ''}）
          </span>
        ) : (
          <span>深度学习模型：未加载（该分支按均匀分布参与融合）</span>
        )}
      </div>

      <div className="section-heading">
        <div>
          <h2>排序靠前的组合</h2>
          <p>
            根据当前配置的统计分数排序，<strong>不是中奖概率</strong>。
            {result.expectedHits !== undefined && (
              <>
                {' '}「期望命中」按模型给的每号概率算这一注平均能中几个号 ——
                随机基准：袋模型 = 一注号数 × 每期开号数 / 号码池大小；
                按位模型 = 位数 / 号码池大小（各位命中概率之和）。
              </>
            )}
          </p>
        </div>
        <button type="button" className="btn" onClick={copyText}>
          {copied ? '✓ 已复制' : '复制组合'}
        </button>
      </div>

      <div className="combo-list">
        {result.topCombinations.map((c, i) => {
          const ratio = comboSpan > 1e-9 ? (c.finalScore - minComboScore) / comboSpan : 1;
          const scorePct = Math.max(12, Math.round(ratio * 100));
          return (
            <div key={i} className="combo-card">
              <div className="combo-rank">{i + 1}</div>
              <div className="combo-numbers">
                {c.combo.map((n, idx) => (
                  // ⚠ key 必须带下标：数字型彩种（3D / 排列3 / 排列5 / 七星彩）
                  //   是**按位**的，不同位可能选到同一个数字（如 8 8 6），
                  //   只用号码做 key 会撞车 → React 报「two children with the same key」
                  //   并可能丢渲染。
                  <span className="ball" key={`${idx}-${n}`}>{pad(n)}</span>
                ))}
                {c.special && c.special.length > 0 && (
                  <>
                    <span className="combo-plus" aria-hidden="true">+</span>
                    {c.special.map((n) => (
                      <span className="ball special" key={`s-${n}`}>{pad(n)}</span>
                    ))}
                  </>
                )}
              </div>
              <div className="combo-score">
                <span className="combo-score-value">{c.finalScore.toFixed(3)}</span>
                {c.expectedHits !== undefined && (
                  <span
                    className="combo-score-hits"
                    title="按模型给的每号概率算，这一注期望能命中几个号（随机基准见下方说明）"
                  >
                    期望命中 {c.expectedHits.toFixed(2)} 个
                    {c.popularity !== undefined && ` · 热选度 ${Math.round(c.popularity)}`}
                  </span>
                )}
                {c.expectedHits === undefined && c.popularity !== undefined && (
                  <span
                    className="combo-score-hits"
                    title="反大众热选度（0–100，越低越不易与他人撞号分奖）"
                  >
                    热选度 {Math.round(c.popularity)}
                  </span>
                )}
                <div className="combo-score-bar" aria-hidden="true">
                  <div className="combo-score-fill" style={{ width: `${scorePct}%` }} />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {result.branchPredictions && result.branchPredictions.length > 0 && (
        <section className="predict-section">
          <div className="section-heading">
            <div>
              <h2>三路预测对比</h2>
              <p>
                贝叶斯 / 马尔可夫 / 深度学习各自独立推荐的号码（点击展开）。
                命中数在目标期开奖后回填；当前未开奖显示「待开奖」。
                三路同时入库，可在后台「模型验证」逐期对比里看长期表现。
              </p>
            </div>
          </div>
          <div className="predict-branches">
            {result.branchPredictions.map((b) => (
              <details className="predict-branch" key={b.provider}>
                <summary>
                  <span className="predict-branch-label">{b.label}</span>
                  <span className="predict-branch-hits">
                    {b.hits === null || b.hits === undefined ? '命中：待开奖' : `命中 ${b.hits} 个`}
                  </span>
                </summary>
                <div className="combo-balls predict-branch-balls">
                  {b.numbers.map((n, idx) => (
                    <span className="ball ball-sm" key={`${idx}-${n}`}>{pad(n)}</span>
                  ))}
                </div>
                {b.expectedHits !== undefined && (
                  <p className="muted predict-branch-expected">
                    原始期望命中 {b.expectedHits.toFixed(2)} 个（该分支未经过融合均匀收缩）
                  </p>
                )}
              </details>
            ))}
          </div>
        </section>
      )}

      {result.compoundTickets.length > 0 && (
        <section className="predict-section">
          <div className="section-heading">
            <div>
              <h2>复式推荐</h2>
              <p>取排名靠前的组合，按配置补选号码后展开；注数 = 主号组合数 × 特别号组合数。</p>
            </div>
          </div>
          <div className="compound-list">
            {result.compoundTickets.map((t) => (
              <div className="compound-card" key={t.rank}>
                <div className="compound-head">
                  <span className="compound-rank">#{t.rank}</span>
                  <span className="compound-shape">
                    {t.main.length}{t.special.length > 0 ? `+${t.special.length}` : ''}
                  </span>
                  <span className="compound-bets">{t.betCount} 注</span>
                </div>
                <div className="combo-balls compound-balls">
                  {t.main.map((n, idx) => (
                    <span className="ball" key={`m-${idx}-${n}`}>{pad(n)}</span>
                  ))}
                  {t.special.length > 0 && (
                    <>
                      <span className="combo-plus" aria-hidden="true">+</span>
                      {t.special.map((n, idx) => (
                        <span className="ball special" key={`s-${idx}-${n}`}>{pad(n)}</span>
                      ))}
                    </>
                  )}
                </div>
                {t.positionSets && t.positionSets.length > 0 && (
                  <p className="muted compound-position-sets">
                    每位选号：{t.positionSets.map((set, index) => (
                      <span key={index} className="compound-position-set">
                        [{set.map((n) => pad(n)).join(' ')}]
                      </span>
                    ))}
                  </p>
                )}
                {t.expanded.length > 0 && (
                  <details className="compound-expand">
                    <summary>
                      展开明细（{t.expanded.length} 注{t.truncated ? `，仅显示前 ${t.expanded.length} 注` : ''}）
                    </summary>
                    <div className="compound-bet-grid">
                      {t.expanded.map((bet, index) => (
                        <div className="compound-bet" key={index}>
                          <span className="compound-bet-index">{index + 1}</span>
                          {bet.main.map((n, idx) => (
                            <span className="ball ball-sm" key={`m-${idx}-${n}`}>{pad(n)}</span>
                          ))}
                          {bet.special.length > 0 && (
                            <>
                              <span className="combo-plus" aria-hidden="true">+</span>
                              {bet.special.map((n, idx) => (
                                <span className="ball ball-sm special" key={`s-${idx}-${n}`}>{pad(n)}</span>
                              ))}
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {special && (
        <section className="predict-section predict-special">
          <div className="section-heading">
            <div>
              <h2>{special.label}预测与关联分析</h2>
              <p>
                独立于主号池统计：范围 {special.min}-{special.max}，每期选 {special.pickCount} 个。
                {special.label}单独摇奖，混入主号池会扭曲冷热分布。
              </p>
            </div>
          </div>

          {special.dlModel && (
            <p className="muted">
              {special.label}区已启用独立模型 {special.dlModel.version}
              （{special.dlModel.epochs} 轮
              {special.dlModel.trainDraws !== null ? ` · 训练 ${special.dlModel.trainDraws.toLocaleString('zh-CN')} 期` : ''}
              {special.dlModel.valLoss !== undefined && special.dlModel.valLoss !== null
                ? ` · 留出集 loss ${special.dlModel.valLoss.toFixed(4)}`
                : ''}）
            </p>
          )}

          <div className="predict-special-summary">
            <span className="predict-chip">
              推荐{special.label}
              <strong>
                {special.topPicks.map((n, idx) => (
                  <span className="ball special chip-ball" key={`${idx}-${n}`}>{pad(n)}</span>
                ))}
              </strong>
              {special.expectedHits !== undefined && (
                <small title="按该区每号概率算，推荐的这注期望能命中几个号">
                  期望命中 {special.expectedHits.toFixed(2)} 个
                </small>
              )}
            </span>
            <span className="predict-chip">样本 {special.correlation.totalDraws} 期</span>
            <span className="predict-chip">奇偶 {special.correlation.odd}:{special.correlation.even}</span>
            <span className="predict-chip">
              大小 {special.correlation.small}:{special.correlation.large}
              <small>（≤{special.correlation.center} 记小）</small>
            </span>
            <span className="predict-chip">
              重号率 {pct(special.correlation.repeatDraws, special.correlation.totalDraws - 1)}
            </span>
            <span className="predict-chip">
              与主号奇偶同步 {pct(special.correlation.paritySync, special.correlation.parityTotal)}
            </span>
          </div>

          {/* 特别号评分格子。
              ⚠ 必须有自己的标题：下面主号区也有一个评分格子图（01–33），
              两组格子长得几乎一样、没有小标题时根本分不清哪张是哪张的
              （特别号 01–16 与主号号码区间还重叠，用户会以为「内容交叉了」）。 */}
          <div className="predict-heatmap-heading">
            <h3>{special.label}评分分布</h3>
            <p>颜色越深表示评分越高；与主号评分分布是两套独立统计。</p>
          </div>
          <div
            className="predict-heatmap predict-heatmap-special"
            role="list"
            aria-label={`${special.label}评分`}
          >
            {special.perNumberScores.map((s) => {
              const intensity = specialSpan > 1e-9 ? (s.score - specialMinScore) / specialSpan : 0.5;
              const bg = `color-mix(in srgb, var(--jade) ${Math.round(10 + intensity * 62)}%, var(--surface-raised))`;
              return (
                <div
                  key={s.num}
                  className="predict-heatmap-cell"
                  style={{ background: bg }}
                  role="listitem"
                  aria-label={`${special.label} ${s.num}，评分 ${s.score.toFixed(3)}`}
                  title={`${special.label} ${s.num} · 评分 ${s.score.toFixed(3)}`}
                >
                  <span className="heat-num">{pad(s.num)}</span>
                  <span className="heat-score">{s.score.toFixed(2)}</span>
                </div>
              );
            })}
          </div>

          <div className="predict-special-tables">
            <div>
              <h3>相邻期转移（旧 → 新）</h3>
              {special.correlation.transitions.length === 0 ? (
                <p className="muted">暂无足够数据。</p>
              ) : (
                // 横向滚动容器：表格放不下时在**自己这一格**里滚，
                // 不会把整页撑出横向滚动条（也不会压到右边的表格上）。
                <div className="predict-table-scroll">
                  <table className="predict-output-table">
                    <thead>
                      <tr><th>上一期</th><th>下一期</th><th>次数</th></tr>
                    </thead>
                    <tbody>
                      {special.correlation.transitions.map((t) => (
                        <tr key={`${t.from}-${t.to}`}>
                          <td><span className="ball ball-sm special">{pad(t.from)}</span></td>
                          <td><span className="ball ball-sm special">{pad(t.to)}</span></td>
                          <td className="num">{t.count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h3>各号码与主号和值</h3>
              <div className="predict-special-values">
                <table className="predict-output-table">
                  <thead>
                    <tr><th>号码</th><th>出现</th><th>主号和均值</th><th>遗漏</th></tr>
                  </thead>
                  <tbody>
                    {special.correlation.values.map((v) => (
                      <tr key={v.num}>
                        <td><span className="ball ball-sm special">{pad(v.num)}</span></td>
                        <td className="num">{v.count}</td>
                        <td className="num">{v.count > 0 ? v.avgMainSum.toFixed(1) : '-'}</td>
                        <td className="num">{v.lastSeenDrawsAgo === null ? '-' : v.lastSeenDrawsAgo === 0 ? '本期' : `${v.lastSeenDrawsAgo} 期`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      )}

      {result.providerVersions.dl === 'fallback' && (
        <div className="predict-fallback-notice">
          ⚠ LSTM 模型未加载：深度学习分支按均匀分布参与融合（不再随机采样）。可降低其权重以减少无信息分支的影响。
        </div>
      )}

      {result.perPositionScores && result.perPositionScores.length > 0 && (
        <section className="predict-section">
          <div className="section-heading">
            <div>
              <h2>按位评分分布</h2>
              <p>数字型彩种的每一位各自一个分布；直选要求位位一致。</p>
            </div>
          </div>
          <div className="predict-positions">
            {result.perPositionScores.map((position) => {
              const scores = position.perNumberScores.map((s) => s.score);
              const minScore = Math.min(...scores);
              const maxScore = Math.max(...scores);
              const span = maxScore - minScore;
              return (
                <div className="predict-position" key={position.position}>
                  <h3>第 {position.position} 位</h3>
                  <div
                    className="predict-heatmap"
                    role="list"
                    aria-label={`第 ${position.position} 位评分`}
                  >
                    {position.perNumberScores.map((s) => {
                      const intensity = span > 1e-9 ? (s.score - minScore) / span : 0.5;
                      const bg = `color-mix(in srgb, var(--crimson) ${Math.round(10 + intensity * 62)}%, var(--surface-raised))`;
                      return (
                        <div
                          key={s.num}
                          className="predict-heatmap-cell"
                          style={{ background: bg }}
                          role="listitem"
                          aria-label={`第 ${position.position} 位 号码 ${s.num}，评分 ${s.score.toFixed(3)}`}
                          title={`第 ${position.position} 位 ${s.num} · 评分 ${s.score.toFixed(3)}`}
                        >
                          <span className="heat-num">{pad(s.num)}</span>
                          <span className="heat-score">{s.score.toFixed(2)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="section-heading">
        <div>
          <h2>主号评分分布</h2>
          <p>
            {result.perPositionScores && result.perPositionScores.length > 0
              ? '各位置折叠后的整体号码热度（供参考）。'
              : '颜色深浅表示模型评分相对强弱。'}
          </p>
        </div>
      </div>
      <div
        className="predict-heatmap"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(42px, 1fr))` }}
        role="list"
        aria-label="单号评分"
      >
        {result.perNumberScores.map((s) => {
          const intensity = numberSpan > 1e-9 ? (s.score - minNumberScore) / numberSpan : 0.5;
          const bg = `color-mix(in srgb, var(--crimson) ${Math.round(10 + intensity * 62)}%, var(--surface-raised))`;
          return (
            <div
              key={s.num}
              className="predict-heatmap-cell"
              style={{ background: bg }}
              role="listitem"
              aria-label={`号码 ${s.num}，评分 ${s.score.toFixed(3)}`}
              title={`号码 ${s.num} · 评分 ${s.score.toFixed(3)}`}
            >
              <span className="heat-num">{pad(s.num)}</span>
              <span className="heat-score">{s.score.toFixed(2)}</span>
            </div>
          );
        })}
      </div>

      <p className="muted" style={{ marginTop: '1rem' }}>
        计算时间：{new Date(result.computedAt).toLocaleString('zh-CN')} · 统计实验仅供参考
      </p>
    </div>
  );
}
