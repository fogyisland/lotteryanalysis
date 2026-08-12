import type { Db } from './client';
import type { GameMeta, NormalizedDraw } from '../sources/types';

export function upsertGame(db: Db, game: GameMeta): void {
  db.prepare(`
    INSERT INTO games (code, name, source) VALUES (?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = excluded.name,
      source = CASE
        WHEN games.source = excluded.source THEN games.source
        ELSE games.source || ',' || excluded.source
      END
  `).run(game.code, game.name, game.source);
}

/**
 * 幂等写入。子表采取「先删后插」而非逐行 upsert——若官方事后订正导致某期
 * 奖级数量减少，逐行 upsert 会把旧奖级留在库里，形成一条永远不会被覆盖的脏数据。
 *
 * fetched_at 刻意不参与幂等判定：它记录最近一次采集时间，每次都更新是正确行为。
 *
 * batchId 记录本批数据所属的采集任务，用于失败回滚（Task 4 引入）。
 * 不传则写 NULL——历史数据 / 重跑旧库时维持原样。
 */
export function upsertDraws(
  db: Db,
  draws: NormalizedDraw[],
  batchId?: string | null,
): void {
  const insertDraw = db.prepare(`
    INSERT INTO draws (
      game_code, issue, draw_date, numbers_main, numbers_special,
      sales_amount, pool_amount, source_ref, fetched_at, batch_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_code, issue) DO UPDATE SET
      draw_date       = excluded.draw_date,
      numbers_main    = excluded.numbers_main,
      numbers_special = excluded.numbers_special,
      sales_amount    = excluded.sales_amount,
      pool_amount     = excluded.pool_amount,
      source_ref      = excluded.source_ref,
      fetched_at      = excluded.fetched_at,
      batch_id        = excluded.batch_id
  `);

  const clearTiers = db.prepare('DELETE FROM prize_tiers WHERE game_code=? AND issue=?');
  const clearRegions = db.prepare('DELETE FROM winner_regions WHERE game_code=? AND issue=?');

  const insertTier = db.prepare(`
    INSERT INTO prize_tiers (
      game_code, issue, tier_key, tier_label, tier_order,
      winner_count, prize_per_bet, total_prize
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertRegion = db.prepare(`
    INSERT INTO winner_regions (game_code, issue, region, bet_count) VALUES (?, ?, ?, ?)
  `);

  const now = new Date().toISOString();

  const run = db.transaction((batch: NormalizedDraw[]) => {
    for (const d of batch) {
      insertDraw.run(
        d.gameCode, d.issue, d.drawDate,
        JSON.stringify(d.numbersMain), JSON.stringify(d.numbersSpecial),
        d.salesAmount, d.poolAmount, d.sourceRef, now, batchId ?? null,
      );

      clearTiers.run(d.gameCode, d.issue);
      for (const t of d.prizeTiers) {
        insertTier.run(
          d.gameCode, d.issue, t.tierKey, t.tierLabel, t.tierOrder,
          t.winnerCount, t.prizePerBet, t.totalPrize,
        );
      }

      clearRegions.run(d.gameCode, d.issue);
      for (const r of d.winnerRegions) {
        insertRegion.run(d.gameCode, d.issue, r.region, r.betCount);
      }
    }
  });

  run(draws);
}

export function countDraws(db: Db, gameCode: string): number {
  const row = db.prepare('SELECT count(*) AS c FROM draws WHERE game_code=?').get(gameCode) as { c: number };
  return row.c;
}

/** first_issue_date 不硬编码，由实际采集到的最早一期回填 */
export function backfillFirstIssueDate(db: Db, gameCode: string): void {
  db.prepare(`
    UPDATE games SET first_issue_date = (
      SELECT min(draw_date) FROM draws WHERE game_code = ?
    ) WHERE code = ?
  `).run(gameCode, gameCode);
}
