// 后台「模型验证」页。
//
// 为什么从「模型训练」里拆出来：
//   · **训练页只做训练** —— 训练卡片、轮数与预设、训练记录、模型迁移；
//   · **验证页做设置与验证** —— 预测参数（权重/复式/模型版本）、生成号码分析、
//     模型版本排行（哪个模型在真实开奖上更准）、最近 30 期逐期对比。
//
// 之前这些全挤在 /admin/train 一页里：训练的人要翻过预测表单和评测表格才能
// 看到训练卡片；想看「哪个模型更准」的人又得在一个叫「训练」的页面里找。
// 现在两件事各归各位，后台侧栏也多了一个明确入口。
import Link from 'next/link';
import { GAMES, type GameCode } from '../../../lib/games';
import PredictClient from '../../../game/[code]/predict/PredictClient';
import {
  getModelLeaderboard,
  getIssueComparison,
  isLeaderboardSort,
  PREDICTION_KEEP_ISSUES,
} from '../../../../src/lib/predict/version-eval';
import { listUsableModels, modelFilesPresent } from '../../../../src/lib/predict/model-versions';
import { readTrainingMeta } from '../../../../src/lib/predict/tf';
import { getModelStatus } from '../../../../src/lib/predict/model-status';
import { pool } from '../../../../src/lib/db/client';
import type {
  ModelIssueRow,
  PredictModelOption,
} from '../../../game/[code]/predict/model-eval-types';
import ForwardEvalPanel from './ForwardEvalPanel';
import {
  isForwardModelBetter,
  loadOrComputeForwardEvaluation,
  type ForwardDraw,
  type ForwardModelEvaluation,
} from '../../../../src/lib/predict/forward-model-eval';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import { modelPath } from '../../../../src/lib/predict/model-paths';

export const dynamic = 'force-dynamic';

interface ValidatePageProps {
  searchParams: Promise<{ game?: string; sort?: string; tab?: string }>;
}

export default async function ValidatePage({ searchParams }: ValidatePageProps) {
  const params = await searchParams;
  // 彩种 / 排序来自 URL：验证结果可以直接把链接发给同事看。
  const gameCode = (
    GAMES.some((game) => game.code === params.game) ? params.game : 'ssq'
  ) as GameCode;
  const sort = isLeaderboardSort(params.sort) ? params.sort : 'brier';
  const activeTab = params.tab === 'lstm' && gameCode === 'kl8' ? 'lstm' : 'models';

  const [leaderboard, issueCompare] = activeTab === 'models' ? await Promise.all([
    getModelLeaderboard(pool, gameCode, sort),
    getIssueComparison(pool, gameCode),
  ]) : [[], []];
  const game = GAMES.find((item) => item.code === gameCode) ?? GAMES[0]!;

  // 可选模型（当前 + 历史版本）及其实测表现。
  // 右侧栏的「选择模型」与「最近一期各版本预测」都来自这里 —— 客户端组件
  // 不能读库/读文件，必须在服务端查好后以纯数据传下去。
  const statsByVersion = new Map(leaderboard.map((row) => [row.version, row]));
  const models: PredictModelOption[] = listUsableModels(gameCode).map((ref) => {
    const modelMeta = readTrainingMeta(ref.modelPath);
    const stats = statsByVersion.get(ref.version);
    return {
      version: ref.version,
      label: ref.label,
      isCurrent: ref.isCurrent,
      available: modelFilesPresent(ref.modelPath),
      trainedAt: modelMeta?.trainedAt ?? null,
      epochs: modelMeta?.epochs ?? null,
      trainDraws: modelMeta?.trainDraws ?? null,
      samples: stats?.samples ?? 0,
      avgBrier: stats?.avgBrier ?? null,
      avgHits: stats?.avgHits ?? null,
      specialHits: stats?.specialHits ?? 0,
    };
  });

  const issues: ModelIssueRow[] = issueCompare.map((row) => ({
    issue: row.issue,
    drawDate: row.drawDate,
    actualMain: row.actualMain,
    actualSpecial: row.actualSpecial,
    cells: row.cells.map((cell) => ({
      version: cell.version,
      label: cell.label,
      numbers: cell.numbers,
      special: cell.special,
      hits: cell.hits,
      specialHit: cell.specialHit,
      brier: cell.brier,
    })),
  }));

  const status = getModelStatus(gameCode);
  const meta = GAME_META[gameCode];
  let forwardEvaluation: ForwardModelEvaluation | null = null;
  if (activeTab === 'lstm' && status.present && status.meta && gameCode === 'kl8') {
    const evalOptions = {
      gameCode,
      modelPath: modelPath(gameCode),
      meta: status.meta,
      poolSize: meta.mainMax - meta.mainMin + 1,
      drawPickCount: meta.mainPick,
      betPick: 10,
    };
    try {
      const [drawRows] = await pool.query(
        `SELECT issue, DATE_FORMAT(draw_date, '%Y-%m-%d') AS draw_date, numbers_main
           FROM (
             SELECT issue, draw_date, numbers_main
               FROM draws
              WHERE game_code = ?
              ORDER BY draw_date DESC
              LIMIT 5000
           ) recent_draws
          ORDER BY draw_date ASC`,
        [gameCode],
      );
      const draws: ForwardDraw[] = (drawRows as Array<{
        issue: string;
        draw_date: string;
        numbers_main: string;
      }>).map((row) => {
        let parsed: unknown = [];
        try {
          parsed = JSON.parse(row.numbers_main);
        } catch (error) {
          console.warn(`[validate] 快乐8期 ${row.issue} 开奖号码解析失败`, error);
        }
        return {
          issue: row.issue,
          drawDate: row.draw_date,
          numbers: Array.isArray(parsed)
            ? parsed.map(Number).filter((number) => Number.isInteger(number) && number >= 1 && number <= 80)
            : [],
        };
      });
      // 存档优先：同版本 + 同训练快照直接复用，不重复跑 100 次推理。
      forwardEvaluation = await loadOrComputeForwardEvaluation(pool, { ...evalOptions, draws });
    } catch (error) {
      console.error('[validate] 快乐8 LSTM 前瞻评估失败：', error);
      forwardEvaluation = await loadOrComputeForwardEvaluation(pool, { ...evalOptions, draws: [] });
    }
  }

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">模型验证</h1>
          <p className="page-lede">
            设置预测参数并生成号码分析，再看各模型版本在**真实开奖**上的表现。
            每次预测都会记录一份，开奖后自动回填命中数与校准分 ——
            样本越多，Brier 校准分越可信。
            这些数字只说明这批样本上的表现，<strong>不代表中奖概率</strong>。
          </p>
        </div>
      </header>

      <div className="admin-filter-bar">
        <form method="get" className="admin-filter-actions">
          <label className="admin-filter-field">
            <span>彩种</span>
            <select name="game" defaultValue={gameCode}>
              {GAMES.map((item) => (
                <option key={item.code} value={item.code}>{item.name}</option>
              ))}
            </select>
          </label>
          <label className="admin-filter-field">
            <span>排行排序</span>
            <select name="sort" defaultValue={sort}>
              <option value="brier">校准分 Brier（越小越准）</option>
              <option value="hits">主号平均命中（越大越好）</option>
              <option value="samples">样本数（越多越可信）</option>
            </select>
          </label>
          <button type="submit" className="btn">应用</button>
        </form>
      </div>

      <nav className="admin-filter-tabs" aria-label="验证视图">
        <Link className={`admin-filter-chip${activeTab === 'models' ? ' active' : ''}`} href={`/admin/validate?game=${gameCode}&sort=${sort}&tab=models`}>模型版本评测</Link>
        {gameCode === 'kl8' && (
          <Link className={`admin-filter-chip${activeTab === 'lstm' ? ' active' : ''}`} href={`/admin/validate?game=${gameCode}&sort=${sort}&tab=lstm`}>快乐8 LSTM 前瞻评估</Link>
        )}
      </nav>

      {activeTab === 'lstm' ? (
        forwardEvaluation ? (
          <ForwardEvalPanel evaluation={forwardEvaluation} isBetter={isForwardModelBetter(forwardEvaluation)} />
        ) : (
          <div className="empty">当前没有可用的快乐8 LSTM 模型。训练并部署模型后，页面会评估训练截止期之后的开奖。</div>
        )
      ) : <>

      {/* 当前生效的模型：训练页管「怎么训」，这里管「现在用的是哪一份」。 */}
      <div className="predict-model-bar">
        <strong>当前模型</strong>
        {status.present && status.meta ? (
          <>
            <code>{status.meta.version}</code>
            <span>· {status.meta.epochs} 轮</span>
            {status.meta.finalLoss !== null && (
              <span>· 最终损失 {status.meta.finalLoss.toFixed(4)}</span>
            )}
            {status.meta.trainDraws !== null && (
              <span>· 训练数据 {status.meta.trainDraws.toLocaleString('zh-CN')} 期</span>
            )}
            <span>
              · 训练于 {new Date(status.meta.trainedAt).toLocaleString('zh-CN', { hour12: false })}
            </span>
            <span className="predict-model-bar-hint">
              深度学习通道默认加载这一份模型；可在下方切换到历史版本
              （各版本的实测表现也在右侧栏）
            </span>
          </>
        ) : (
          <>
            <span>未训练 —— 深度学习通道按均匀分布参与融合（贝叶斯与马尔可夫分支照常工作）</span>
            <Link href="/admin/train">去训练</Link>
          </>
        )}
      </div>

      {/* 预测设置 + 生成号码分析 + 各版本实测（右侧栏）。 */}
      <PredictClient gameCode={gameCode} models={models} issues={issues} />

      <div className="section-heading">
        <div>
          <h2>模型版本排行</h2>
          <p>
            每次生成号码分析时，历史版本也会各跑一遍；开奖后按真实号码回填。
            主排序是 <strong>Brier 校准分</strong>（预测概率与实际号码的偏差，越小越准）——
            它是连续量，几十期样本就能看出模型差异；「平均命中」是 0/1 事件的离散统计，
            样本少时基本是噪声排序。两个指标都只说明这批样本上的表现，
            <strong>不代表中奖概率</strong>——每期开奖独立随机。
          </p>
        </div>
      </div>

      {leaderboard.length === 0 ? (
        <div className="empty">
          {game.name}还没有可比较的记录。生成一次号码分析、且对应期开奖后，
          这里会出现各版本的评测结果。
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail">
            <caption className="sr-only">各模型版本的校准分与命中排行</caption>
            <thead>
              <tr>
                <th>版本</th>
                <th className="num">样本数</th>
                <th className="num">校准分 (Brier)</th>
                <th className="num">主号平均命中</th>
                <th className="num">特别号命中</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr key={row.version}>
                  <td>
                    <span className="issue-cell">{row.label}</span>
                    {row.isCurrent && <span className="latest-pill">当前</span>}
                  </td>
                  <td className="num">{row.samples}</td>
                  <td className="num">{row.avgBrier === null ? '—' : row.avgBrier.toFixed(4)}</td>
                  <td className="num">{row.avgHits === null ? '—' : row.avgHits.toFixed(2)}</td>
                  <td className="num">{row.specialHits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-heading">
        <div>
          <h2>最近 {PREDICTION_KEEP_ISSUES} 期逐期对比</h2>
          <p>
            排行是「按版本聚合」的结论，这里是<strong>逐期摊开</strong>：每一期一行，
            每个模型版本一格 —— 该版本当时给出的 Top1 组合，以及实际命中了几个主号。
            能直观看出「哪一期谁猜对了」，而不只是平均分。
            记录只保留最近 {PREDICTION_KEEP_ISSUES} 期（更早的样本对判断模型差异没有额外信息量）。
          </p>
        </div>
      </div>

      {issueCompare.length === 0 ? (
        <div className="empty">
          {game.name}还没有可逐期对比的记录。生成号码分析、且对应期开奖后，
          这里会出现每一期各模型的预测对照。
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail issue-compare-table">
            <caption className="sr-only">最近 {PREDICTION_KEEP_ISSUES} 期各模型版本的逐期预测对比</caption>
            <thead>
              <tr>
                <th>期号</th>
                <th>实际开奖</th>
                {issueCompare[0]!.cells.map((cell) => (
                  <th key={cell.version}>
                    {cell.label}
                    {cell.isCurrent && <span className="latest-pill">当前</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {issueCompare.map((row) => (
                <tr key={row.issue}>
                  <td>
                    <span className="issue-cell">第 {row.issue} 期</span>
                    <small className="issue-compare-date">{row.drawDate}</small>
                  </td>
                  <td>
                    {row.actualMain.length > 0 ? (
                      <span className="combo-balls">
                        {row.actualMain.map((num, index) => (
                          <span className="ball ball-sm" key={`a-${row.issue}-${index}`}>
                            {String(num).padStart(2, '0')}
                          </span>
                        ))}
                        {row.actualSpecial.length > 0 && (
                          <>
                            <span className="combo-plus" aria-hidden="true">+</span>
                            {row.actualSpecial.map((num, index) => (
                              <span className="ball ball-sm special" key={`as-${row.issue}-${index}`}>
                                {String(num).padStart(2, '0')}
                              </span>
                            ))}
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="muted">待开奖</span>
                    )}
                  </td>
                  {row.cells.map((cell) => (
                    <td key={cell.version}>
                      <span className="issue-compare-cell">
                        <span className="combo-balls">
                          {cell.numbers.map((num, index) => (
                            <span
                              className={`ball ball-sm${
                                cell.hits !== null && row.actualMain.includes(num) ? ' ball-hit' : ''
                              }`}
                              key={`p-${row.issue}-${cell.version}-${index}`}
                            >
                              {String(num).padStart(2, '0')}
                            </span>
                          ))}
                        </span>
                        <small className="issue-compare-hits">
                          {cell.hits === null
                            ? '未打分'
                            : `命中 ${cell.hits}${
                              cell.specialHit === null ? '' : cell.specialHit ? ' · 特别号✓' : ' · 特别号✗'
                            }`}
                        </small>
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>}
    </section>
  );
}
