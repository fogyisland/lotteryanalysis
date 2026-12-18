import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getActiveSessionCached } from '@/app/lib/session';
import { pool } from '@/src/lib/db/client';
import { listPredictRuns, countPredictRuns, MAX_PREDICT_HISTORY } from '@/src/lib/predict/history';
import { getDrawsForCompare, comparePrediction, type DrawForCompare } from '@/src/lib/predict/target';
import { GAMES, getGameMeta } from '@/app/lib/games';
import type { GameCode } from '@/app/lib/games';

export const dynamic = 'force-dynamic';

/**
 * 每页条数。
 *
 * 手机上一条记录就是一张卡片（7 行字段），20 条已经要滑好几屏；
 * 桌面端 20 行也不至于出现超长页面。翻页比一次性灌 50 条更快、更省内存。
 */
const PAGE_SIZE = 20;

interface PredictionsPageProps {
  searchParams: Promise<{ game?: string; page?: string }>;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function ballKey(prefix: string, index: number, num: number): string {
  return `${prefix}-${index}-${num}`;
}

/** 列表链接：保留彩种筛选，只在需要时带 page（第 1 页用干净地址）。 */
function listHref(gameCode: string | undefined, page: number): string {
  const params = new URLSearchParams();
  if (gameCode) params.set('game', gameCode);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `/app/predictions?${search}` : '/app/predictions';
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

export default async function PredictionsPage({ searchParams }: PredictionsPageProps) {
  const session = await getActiveSessionCached();
  if (!session) redirect('/admin/login');

  const params = await searchParams;
  // 彩种只接受目录里的白名单值，其余一律当「全部」——不做静默 404
  const rawGame = params.game?.trim() ?? '';
  const gameCode = GAMES.some((game) => game.code === rawGame) ? rawGame : undefined;
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? '1', 10) || 1);

  const total = await countPredictRuns(pool, session.userId, { gameCode });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // 页码越界（比如记录被裁剪掉）时落到最后一页，而不是给个空表格
  const page = Math.min(requestedPage, totalPages);

  const runs = await listPredictRuns(pool, session.userId, {
    gameCode,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });
  const actuals = await loadActualDraws(runs);

  const activeGame = gameCode ? getGameMeta(gameCode) : null;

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
            登录状态下每次运行预测都会自动保存参数与结果快照，每人最多保留最近 {MAX_PREDICT_HISTORY} 条。
            每条记录都记着「预测针对哪一期」—— 该期开奖入库后，这里直接给出逐号对比。
            历史按人隔离，仅有本人可见；模型输出仅供统计实验参考。
          </p>
        </div>
      </header>

      <div className="filter-chips" role="group" aria-label="按彩种筛选预测历史">
        <Link
          href={listHref(undefined, 1)}
          className={gameCode ? undefined : 'active'}
          aria-current={gameCode ? undefined : 'true'}
        >
          全部彩种
        </Link>
        {GAMES.map((game) => (
          <Link
            key={game.code}
            href={listHref(game.code, 1)}
            className={game.code === gameCode ? 'active' : undefined}
            aria-current={game.code === gameCode ? 'true' : undefined}
          >
            {game.name}
          </Link>
        ))}
      </div>

      {runs.length === 0 ? (
        activeGame ? (
          <div className="empty">
            <strong className="empty-title">{activeGame.name}还没有预测记录</strong>
            <span className="empty-text">
              去 <Link href={`/app/games/${activeGame.code}/predict`}>{activeGame.name}的模型实验</Link>
              运行一次，或 <Link href="/app/predictions">查看全部彩种</Link>。
            </span>
          </div>
        ) : (
          <div className="empty">
            <strong className="empty-title">还没有预测记录</strong>
            <span className="empty-text">
              去 <Link href="/app/games">数据中心</Link> 选择一个彩种，运行一次模型实验后这里会自动出现记录。
            </span>
          </div>
        )
      ) : (
        <>
          <div className="admin-list-toolbar">
            <span className="admin-list-count">
              共 <strong>{total.toLocaleString('zh-CN')}</strong> 条（{activeGame?.name ?? '全部彩种'}）
              · 第 {page} / {totalPages} 页
            </span>
          </div>
          <div className="table-wrap">
            <table className="draws draws-detail predict-history-table table-cards">
              <caption className="sr-only">
                {activeGame?.name ?? '全部彩种'}预测历史第 {page} 页，共 {totalPages} 页
              </caption>
              <thead>
                <tr>
                  <th>保存时间</th>
                  <th>彩种</th>
                  <th>目标期号</th>
                  <th>推荐组合（前 3 组）</th>
                  <th>特别号</th>
                  <th>开奖对比</th>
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
                      <td data-label="彩种"><span className="issue-cell">{meta?.name ?? run.gameCode}</span></td>
                      <td data-label="目标期号">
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
                      <td data-label="推荐组合（前 3 组）">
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
                      <td data-label="推荐特别号">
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
                      <td data-label="开奖对比">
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
                      <td data-label="操作"><Link href={`/app/predictions/${run.id}`}>查看</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <nav className="admin-pagination" aria-label="预测历史分页">
              {page <= 1 ? (
                <span className="btn is-disabled" aria-disabled="true">上一页</span>
              ) : (
                <Link className="btn" href={listHref(gameCode, page - 1)}>上一页</Link>
              )}
              <span className="admin-pagination-info">第 {page} / {totalPages} 页</span>
              {page >= totalPages ? (
                <span className="btn is-disabled" aria-disabled="true">下一页</span>
              ) : (
                <Link className="btn" href={listHref(gameCode, page + 1)}>下一页</Link>
              )}
            </nav>
          )}
        </>
      )}
    </>
  );
}
