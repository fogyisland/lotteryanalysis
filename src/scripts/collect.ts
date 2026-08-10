import { openDb, DEFAULT_DB_PATH } from '../lib/db/client.js';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert.js';
import { SOURCES } from '../lib/sources/registry.js';
import type { NormalizedDraw } from '../lib/sources/types.js';

interface Args {
  replay: boolean;
  games: string[] | null;
  dbPath: string;
}

function parseArgs(argv: string[]): Args {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const dbPath = argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  return {
    replay: argv.includes('--replay'),
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dbPath: dbPath ?? DEFAULT_DB_PATH,
  };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targets = args.games
    ? SOURCES.filter((s) => args.games!.includes(s.code))
    : SOURCES;

  if (targets.length === 0) {
    console.error(`没有匹配的彩种。可选：${SOURCES.map((s) => s.code).join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const db = openDb(args.dbPath);
  console.log(`数据库：${args.dbPath}${args.replay ? '（从存档回放）' : ''}\n`);

  const failures: string[] = [];

  for (const source of targets) {
    const started = Date.now();
    upsertGame(db, { code: source.code, name: source.name, source: source.source });

    // 整个彩种收齐后再写库：若中途抓取失败，宁可这一轮不写，
    // 也不要留下一份看起来完整、实则缺页的数据
    const draws: NormalizedDraw[] = [];

    try {
      for await (const draw of source.fetchAll({ replay: args.replay })) {
        draws.push(draw);
      }
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：${msg}`);
      failures.push(source.code);
      continue;
    }

    upsertDraws(db, draws);
    backfillFirstIssueDate(db, source.code);

    const total = countDraws(db, source.code);
    const earliest = db
      .prepare('SELECT min(draw_date) AS d FROM draws WHERE game_code=?')
      .get(source.code) as { d: string | null };
    const secs = ((Date.now() - started) / 1000).toFixed(1);

    console.log(
      `✓ ${source.name.padEnd(6)} 本次 ${fmt(draws.length).padStart(7)} 期 ` +
      `| 库内 ${fmt(total).padStart(7)} 期 | 最早 ${earliest.d ?? '—'} | ${secs}s`,
    );
  }

  const grand = db.prepare('SELECT count(*) AS c FROM draws').get() as { c: number };
  console.log(`\n合计 ${fmt(grand.c)} 期`);

  if (failures.length > 0) {
    console.error(`\n以下彩种未完成：${failures.join(', ')}`);
    process.exitCode = 1;
  }

  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
