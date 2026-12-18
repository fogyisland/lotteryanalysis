import type { PoolConnection } from 'mysql2/promise';
import { tx, type Db } from './client';
import type { GameMeta, NormalizedDraw } from '../sources/types';

/** 每个事务里一批处理多少期（控制单条 SQL 的包大小：200 期约几十 KB）。 */
const DRAW_CHUNK_SIZE = 200;
/** 子表每条批量 INSERT 最多多少行（避开 max_allowed_packet）。 */
const CHILD_CHUNK_SIZE = 1000;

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
 * 同一 (gameCode, issue) 在一批里出现多次时只留**最后一条**。
 *
 * 逐期顺序写入时，后一条会覆盖前一条（子表先删后插，最终状态 = 最后一条）。
 * 批量写入如果不去重，同一期的子表行会被插两份（主键冲突），语义也不一致。
 */
function dedupeKeepLast(draws: readonly NormalizedDraw[]): NormalizedDraw[] {
  const indexByKey = new Map<string, number>();
  const unique: NormalizedDraw[] = [];
  for (const draw of draws) {
    const key = `${draw.gameCode}\u0000${draw.issue}`;
    const existing = indexByKey.get(key);
    if (existing === undefined) {
      indexByKey.set(key, unique.length);
      unique.push(draw);
    } else {
      unique[existing] = draw;
    }
  }
  return unique;
}

/** 一批（≤ DRAW_CHUNK_SIZE 期）的写入：主表一次多值 upsert，子表先删后批量插。 */
async function upsertDrawChunk(
  conn: PoolConnection,
  chunk: readonly NormalizedDraw[],
  now: string,
  batchId: string | null,
): Promise<void> {
  // ① 主表：`VALUES ?` 由 mysql2 展开成 (…),(…)，一次往返写完这一批。
  await conn.query(
    `INSERT INTO draws (
       game_code, issue, draw_date, numbers_main, numbers_special,
       sales_amount, pool_amount, source_ref, fetched_at, batch_id
     ) VALUES ?
     ON DUPLICATE KEY UPDATE
       draw_date       = VALUES(draw_date),
       numbers_main    = VALUES(numbers_main),
       numbers_special = VALUES(numbers_special),
       sales_amount    = VALUES(sales_amount),
       pool_amount     = VALUES(pool_amount),
       source_ref      = VALUES(source_ref),
       fetched_at      = VALUES(fetched_at),
       batch_id        = VALUES(batch_id)`,
    [chunk.map((d) => [
      d.gameCode, d.issue, d.drawDate,
      JSON.stringify(d.numbersMain), JSON.stringify(d.numbersSpecial),
      d.salesAmount, d.poolAmount, d.sourceRef, now, batchId,
    ])],
  );

  // ② 子表先删：按彩种分组，每组一条 `DELETE … IN (?)`。
  const issuesByGame = new Map<string, string[]>();
  for (const d of chunk) {
    const issues = issuesByGame.get(d.gameCode);
    if (issues) issues.push(d.issue);
    else issuesByGame.set(d.gameCode, [d.issue]);
  }
  for (const [gameCode, issues] of issuesByGame) {
    await conn.query('DELETE FROM prize_tiers WHERE game_code = ? AND issue IN (?)', [gameCode, issues]);
    await conn.query('DELETE FROM winner_regions WHERE game_code = ? AND issue IN (?)', [gameCode, issues]);
  }

  // ③ 子表批量插入：整批的奖级 / 地区行攒在一起，分块多值 INSERT。
  const tierRows: unknown[][] = [];
  const regionRows: unknown[][] = [];
  for (const d of chunk) {
    for (const t of d.prizeTiers) {
      tierRows.push([
        d.gameCode, d.issue, t.tierKey, t.tierLabel, t.tierOrder,
        t.winnerCount, t.prizePerBet, t.totalPrize,
      ]);
    }
    for (const r of d.winnerRegions) {
      regionRows.push([d.gameCode, d.issue, r.region, r.betCount]);
    }
  }
  for (let i = 0; i < tierRows.length; i += CHILD_CHUNK_SIZE) {
    await conn.query(
      `INSERT INTO prize_tiers (
         game_code, issue, tier_key, tier_label, \`tier_order\`,
         winner_count, prize_per_bet, total_prize
       ) VALUES ?`,
      [tierRows.slice(i, i + CHILD_CHUNK_SIZE)],
    );
  }
  for (let i = 0; i < regionRows.length; i += CHILD_CHUNK_SIZE) {
    await conn.query(
      'INSERT INTO winner_regions (game_code, issue, region, bet_count) VALUES ?',
      [regionRows.slice(i, i + CHILD_CHUNK_SIZE)],
    );
  }
}

/**
 * 幂等写入。子表采取「先删后插」而非逐行 upsert——若官方事后订正导致某期
 * 奖级数量减少，逐行 upsert 会把旧奖级留在库里，形成一条永远不会被覆盖的脏数据。
 *
 * fetched_at 刻意不参与幂等判定：它记录最近一次采集时间，每次都更新是正确行为。
 *
 * batchId 记录本批数据所属的采集任务，用于失败回滚（Task 4 引入）。
 * 不传则写 NULL——历史数据 / 重跑旧库时维持原样。
 *
 * ## 为什么是批量
 *
 * 早先是「每期：1 条 draws upsert + 删奖级 + 逐行插奖级 + 删地区 + 逐行插地区」，
 * 一期 10~40 次往返。`--full` 拉一个彩种的全量历史（几千期）就是**几万次往返**，
 * 全程独占一条连接、顶着一条长事务。
 *
 * 现在按 200 期一批：draws 一次多值 upsert，子表按彩种一条 `DELETE … IN (?)`
 * 再分块多值 INSERT —— 往返从「每期几十次」降到「每批几次」。
 * **事务边界不变**：整批仍在同一个事务里，要么全成功要么全回滚。
 */
export async function upsertDraws(
  draws: NormalizedDraw[],
  batchId?: string | null,
): Promise<void> {
  if (draws.length === 0) return;
  const now = new Date().toISOString();
  const unique = dedupeKeepLast(draws);

  await tx(async (conn) => {
    for (let offset = 0; offset < unique.length; offset += DRAW_CHUNK_SIZE) {
      await upsertDrawChunk(conn, unique.slice(offset, offset + DRAW_CHUNK_SIZE), now, batchId ?? null);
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
