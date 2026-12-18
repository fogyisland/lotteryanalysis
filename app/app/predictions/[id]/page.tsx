import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getActiveSessionCached } from '@/app/lib/session';
import { pool } from '@/src/lib/db/client';
import { getPredictRun } from '@/src/lib/predict/history';
import {
  getDrawForCompare,
  comparePrediction,
  type DrawForCompare,
} from '@/src/lib/predict/target';
import { getGameMeta } from '@/app/lib/games';
import type { GameCode } from '@/app/lib/games';
import PredictOutput from '@/app/game/[code]/predict/PredictOutput';

export const dynamic = 'force-dynamic';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function key(prefix: string, index: number, num: number): string {
  return `${prefix}-${index}-${num}`;
}

export default async function PredictRunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getActiveSessionCached();
  if (!session) redirect('/admin/login');

  const runId = Number(id);
  if (!Number.isInteger(runId) || runId <= 0) notFound();

  // 按 id + user_id 双条件取 —— 别人的记录取不到
  const run = await getPredictRun(pool, session.userId, runId);
  if (!run) notFound();

  const meta = getGameMeta(run.gameCode);
  const top = run.result.topCombinations[0] ?? null;

  let actual: DrawForCompare | null = null;
  if (run.targetIssue) {
    actual = await getDrawForCompare(pool, run.gameCode as GameCode, run.targetIssue);
  }
  const comparison = actual && top
    ? comparePrediction(top.combo, top.special ?? [], actual)
    : null;

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/predictions">预测历史</Link><span aria-hidden="true">/</span>
        <span>第 {run.id} 条</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">
            个人空间 / 预测历史 / {meta?.name ?? run.gameCode}
          </span>
          <h1 className="page-title">
            {run.targetIssue ? `第 ${run.targetIssue} 期预测` : '预测详情'}
          </h1>
          <p className="page-lede">
            保存于 {run.createdAt} ·{' '}
            {run.weightMode === 'manual' ? '手动权重' : '自适应权重'}
            {run.targetDrawDate && ` · 目标期预计 ${run.targetDrawDate} 开奖`}
          </p>
        </div>
      </header>

      {run.targetIssue && (
        <section className="settings-card predict-compare-card" aria-labelledby="predict-compare">
          <div className="settings-card-head">
            <div>
              <h3 id="predict-compare">预测 vs 实际开奖</h3>
              <p className="muted">
                对比的是这次预测针对的那一期（第 {run.targetIssue} 期）
                {actual ? `（开奖日期 ${actual.drawDate}）` : '—— 该期尚未入库'}.
              </p>
            </div>
          </div>

          {comparison && actual && top ? (
            <div className="predict-compare-rows">
              <div className="predict-compare-row">
                <span className="predict-compare-label">预测 Top1</span>
                <span className="combo-balls">
                  {top.combo.map((num, index) => (
                    <span
                      className={`ball${actual.numbersMain.includes(num) ? ' ball-hit' : ''}`}
                      key={key('pm', index, num)}
                    >
                      {pad(num)}
                    </span>
                  ))}
                  {top.special && top.special.length > 0 && (
                    <>
                      <span className="combo-plus" aria-hidden="true">+</span>
                      {top.special.map((num, index) => (
                        <span
                          className={`ball special${actual.numbersSpecial.includes(num) ? ' ball-hit' : ''}`}
                          key={key('ps', index, num)}
                        >
                          {pad(num)}
                        </span>
                      ))}
                    </>
                  )}
                </span>
              </div>
              <div className="predict-compare-row">
                <span className="predict-compare-label">实际开奖</span>
                <span className="combo-balls">
                  {actual.numbersMain.map((num, index) => (
                    <span
                      className={`ball${top.combo.includes(num) ? ' ball-hit' : ''}`}
                      key={key('am', index, num)}
                    >
                      {pad(num)}
                    </span>
                  ))}
                  {actual.numbersSpecial.length > 0 && (
                    <>
                      <span className="combo-plus" aria-hidden="true">+</span>
                      {actual.numbersSpecial.map((num, index) => (
                        <span
                          className={`ball special${(top.special ?? []).includes(num) ? ' ball-hit' : ''}`}
                          key={key('as', index, num)}
                        >
                          {pad(num)}
                        </span>
                      ))}
                    </>
                  )}
                </span>
              </div>
              <p className="predict-compare-summary">
                主号命中 <strong>{comparison.mainHits}/{comparison.mainTotal}</strong>
                {comparison.specialHit !== null && (
                  <> · 特别号{comparison.specialHit ? '命中' : '未中'}</>
                )}
                {comparison.missedMain.length > 0 && (
                  <> · 漏掉的号 {comparison.missedMain.map(pad).join(' ')}</>
                )}
              </p>
            </div>
          ) : (
            <p className="muted">
              {run.targetIssue
                ? '该期还没开奖（或数据尚未采集入库），开奖后回到这个页面就能看到逐号对比。'
                : '这条记录没有目标期号（早期版本保存的历史），无法自动对比。'}
            </p>
          )}
        </section>
      )}

      <PredictOutput result={run.result} gameCode={run.gameCode} />
    </>
  );
}
