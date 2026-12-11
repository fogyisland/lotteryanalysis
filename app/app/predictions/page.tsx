import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getActiveSession } from '@/src/lib/auth/session';
import { pool } from '@/src/lib/db/client';
import { listPredictRuns, MAX_PREDICT_HISTORY } from '@/src/lib/predict/history';
import { getDrawsForCompare, comparePrediction, type DrawForCompare } from '@/src/lib/predict/target';
import { getGameMeta } from '@/app/lib/games';
import type { GameCode } from '@/app/lib/games';

export const dynamic = 'force-dynamic';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function ballKey(prefix: string, index: number, num: number): string {
  return `${prefix}-${index}-${num}`;
}

/**
 * 批量取目标期号的真实开奖号码（对比用）。
 *
 * 按彩种分组查 —— 不同彩种的期号互不相干（"2026142" 是双色球的，"26141" 是大乐透的）。
 */
async function loadActualDraws(
  runs: Array<{ gameCode: string; targetIssue: string | null }>,
): Promise<Map<string, DrawForCompare>> {
  const issuesByGame = new Map<string, string[]>();
  for (const run of runs) {
    if (!run.targetIssue) continue;
    const list = issuesByGame.get(run.gameCode) ?? [];
    list.push(run.targetIssue);
    issuesByGame.set(run.gameCode, list);
  }

  const out = new Map<string, DrawForCompare>();
  for (const [gameCode, issues] of issuesByGame) {
    const draws = await getDrawsForCompare(pool, gameCode as GameCode, issues);
    for (const [issue, draw] of draws) out.set(`${gameCode}:${issue}`, draw);
  }
  return out;
}

export default async function PredictionsPage() {
  const session = await getActiveSession();
  if (!session) redirect('/admin/login');

  const runs = await listPredictRuns(pool, session.userId, { limit: 50 });
  const actuals = await loadActualDraws(runs);

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span><span>预测历史</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">个人空间 / 预测历史</span>
          <h1 className="page-title">预测历史</h1>
          <p className="page-lede">
            登录状态下每次运行预测都会自动保存参数与结果快照，只保留最近 {MAX_PREDICT_HISTORY} 条。
            每条记录都记着「预测针对哪一期」—— 该期开奖入库后，这里直接给出逐号对比。
            历史按人隔离，仅有本人可见；模型输出仅供统计实验参考。
          </p>
        </div>
      </header>

      {runs.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">还没有预测记录</strong>
          <span className="empty-text">
            去 <Link href="/app/games">数据中心</Link> 选择一个彩种，运行一次模型实验后这里会自动出现记录。
          </span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail predict-history-table">
            <caption className="sr-only">最近 50 条预测历史</caption>
            <thead>
              <tr>
                <th>保存时间</th>
                <th>彩种</th>
                <th>目标期号</th>
                <th>推荐组合（前 3 组）</th>
                <th>特别号</th>
                <th>与实际开奖对比</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const meta = getGameMeta(run.gameCode);
                const top = run.summary.combos[0];
                const actual = run.targetIssue
                  ? actuals.get(`${run.gameCode}:${run.targetIssue}`) ?? null
                  : null;
                const comparison = actual && top
                  ? comparePrediction(top.combo, top.special ?? [], actual)
                  : null;
                return (
                  <tr key={run.id}>
                    <td><span className="draw-date">{run.createdAt}</span></td>
                    <td><span className="issue-cell">{meta?.name ?? run.gameCode}</span></td>
                    <td>
                      {run.targetIssue ? (
                        <span className="predict-target-cell">
                          <strong>第 {run.targetIssue} 期</strong>
                          {run.targetDrawDate && (
                            <small>预计 {run.targetDrawDate}</small>
                          )}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <div className="predict-history-combos">
                        {run.summary.combos.map((combo, index) => (
                          <div className="predict-history-combo" key={`${run.id}-${index}`}>
                            <span className="predict-history-rank">{index + 1}</span>
                            {combo.combo.map((num) => (
                              <span className="ball ball-sm" key={ballKey(`m-${run.id}-${index}`, index, num)}>{pad(num)}</span>
                            ))}
                            {combo.special && combo.special.length > 0 && (
                              <>
                                <span className="combo-plus" aria-hidden="true">+</span>
                                {combo.special.map((num) => (
                                  <span className="ball ball-sm special" key={ballKey(`s-${run.id}-${index}`, index, num)}>{pad(num)}</span>
                                ))}
                              </>
                            )}
                          </div>
                        ))}
                        {run.summary.combos.length === 0 && <span className="muted">—</span>}
                      </div>
                    </td>
                    <td>
                      {run.summary.specialTopPicks && run.summary.specialTopPicks.length > 0 ? (
                        <span className="predict-history-special">
                          {run.summary.specialTopPicks.map((num) => (
                            <span className="ball ball-sm special" key={ballKey(`sp-${run.id}`, 0, num)}>{pad(num)}</span>
                          ))}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {comparison && actual ? (
                        <span className="predict-compare">
                          <span className="predict-compare-hits">
                            主号命中 {comparison.mainHits}/{comparison.mainTotal}
                            {comparison.specialHit !== null && (
                              <> · 特别号{comparison.specialHit ? '命中' : '未中'}</>
                            )}
                          </span>
                          <span className="predict-compare-actual">
                            实际 {actual.numbersMain.map(pad).join(' ')}
                            {actual.numbersSpecial.length > 0 && (
                              <> + {actual.numbersSpecial.map(pad).join(' ')}</>
                            )}
                          </span>
                        </span>
                      ) : run.targetIssue ? (
                        <span className="muted">待开奖入库</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td><Link href={`/app/predictions/${run.id}`}>查看</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="muted" style={{ marginTop: '1rem' }}>
        共 {runs.length} 条（最多显示最近 50 条，每人最多保留 {MAX_PREDICT_HISTORY} 条）。
      </p>
    </>
  );
}
