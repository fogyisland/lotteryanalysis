import { tx, type Db } from './client';
import type { GameMeta, NormalizedDraw } from '../sources/types';

export async function upsertGame(db: Db, game: GameMeta): Promise<void> {
  await db.query(
    `INSERT INTO games (code, name, source) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE
       name = VALUES(name),
       source = CASE
         -- FIND_IN_SET 做「逗号分隔列表内的精确匹配」：来源已经在列表里就
         -- 不再追加。旧实现无条件 CONCAT，ssq 的 source 会累积成
         -- 'zhcw,cwl,zhcw,cwl,zhcw,cwl,...'。
         WHEN FIND_IN_SET(VALUES(source), games.source) > 0 THEN games.source
         ELSE CONCAT(games.source, ',', VALUES(source))
       END`,
    [game.code, game.name, game.source],
  );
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
export async function upsertDraws(
  draws: NormalizedDraw[],
  batchId?: string | null,
): Promise<void> {
  const now = new Date().toISOString();

  await tx(async (conn) => {
    for (const d of draws) {
      await conn.query(
        `INSERT INTO draws (
           game_code, issue, draw_date, numbers_main, numbers_special,
           sales_amount, pool_amount, source_ref, fetched_at, batch_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           draw_date       = VALUES(draw_date),
           numbers_main    = VALUES(numbers_main),
           numbers_special = VALUES(numbers_special),
           sales_amount    = VALUES(sales_amount),
           pool_amount     = VALUES(pool_amount),
           source_ref      = VALUES(source_ref),
           fetched_at      = VALUES(fetched_at),
           batch_id        = VALUES(batch_id)`,
        [
          d.gameCode, d.issue, d.drawDate,
          JSON.stringify(d.numbersMain), JSON.stringify(d.numbersSpecial),
          d.salesAmount, d.poolAmount, d.sourceRef, now, batchId ?? null,
        ],
      );

      await conn.query('DELETE FROM prize_tiers WHERE game_code=? AND issue=?', [d.gameCode, d.issue]);
      for (const t of d.prizeTiers) {
        await conn.query(
          `INSERT INTO prize_tiers (
             game_code, issue, tier_key, tier_label, \`tier_order\`,
             winner_count, prize_per_bet, total_prize
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            d.gameCode, d.issue, t.tierKey, t.tierLabel, t.tierOrder,
            t.winnerCount, t.prizePerBet, t.totalPrize,
          ],
        );
      }

      await conn.query('DELETE FROM winner_regions WHERE game_code=? AND issue=?', [d.gameCode, d.issue]);
      for (const r of d.winnerRegions) {
        await conn.query(
          'INSERT INTO winner_regions (game_code, issue, region, bet_count) VALUES (?, ?, ?, ?)',
          [d.gameCode, d.issue, r.region, r.betCount],
        );
      }
    }
  });
}

export async function countDraws(db: Db, gameCode: string): Promise<number> {
  const [rows] = await db.query(
    'SELECT count(*) AS c FROM draws WHERE game_code=?',
    [gameCode],
  );
  const row = (rows as Array<{ c: number }>)[0];
  return row?.c ?? 0;
}

/** first_issue_date 不硬编码，由实际采集到的最早一期回填 */
export async function backfillFirstIssueDate(db: Db, gameCode: string): Promise<void> {
  await db.query(
    `UPDATE games SET first_issue_date = (
       SELECT min(draw_date) FROM draws WHERE game_code = ?
     ) WHERE code = ?`,
    [gameCode, gameCode],
  );
}
