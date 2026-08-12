import { createWriteStream } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb, DEFAULT_DB_PATH } from '../lib/db/client';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert';
import { SOURCES } from '../lib/sources/registry';
import type { NormalizedDraw } from '../lib/sources/types';
import { randomUUID, insertJob, updateJobStatus } from '../lib/jobs/db';
import type { JobStatusUpdate } from '../lib/jobs/db';

interface Args {
  replay: boolean;
  games: string[] | null;
  dbPath: string;
  batchId: string;
  logFile: string;
  jobId: string | null;
}

function parseArgs(argv: string[]): Args {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const dbPath = argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  const batchId = argv.find((a) => a.startsWith('--batch-id='))?.slice('--batch-id='.length);
  const logFile = argv.find((a) => a.startsWith('--log-file='))?.slice('--log-file='.length);
  const jobId = argv.find((a) => a.startsWith('--job-id='))?.slice('--job-id='.length);
  return {
    replay: argv.includes('--replay'),
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dbPath: dbPath ?? DEFAULT_DB_PATH,
    batchId: batchId ?? randomUUID(),
    logFile: logFile ?? `data/raw/.log/${randomUUID()}.log`,
    jobId: jobId ?? null,
  };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * 把 process.stdout.write 同时镜像到 log 文件。
 * stdout 是 TTY 时不镜像，避免双重输出；子进程 spawn 时 stdio.piped 不带 TTY，镜像生效。
 */
function teeStdout(logPath: string): void {
  mkdirSync(dirname(logPath), { recursive: true });
  const stream = createWriteStream(logPath, { flags: 'a' });
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown) = (chunk: string | Buffer | Uint8Array): boolean => {
    stream.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
    return orig(chunk);
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  teeStdout(args.logFile);

  const targets = args.games
    ? SOURCES.filter((s) => args.games!.includes(s.code))
    : SOURCES;

  if (targets.length === 0) {
    console.error(`没有匹配的彩种。可选：${SOURCES.map((s) => s.code).join(', ')}`);
    process.exitCode = 1;
    finishJob(args, 'failed', 'no_targets', 1);
    return;
  }

  const db = openDb(args.dbPath);
  console.log(`数据库：${args.dbPath}${args.replay ? '（从存档回放）' : ''}`);
  console.log(`batch_id：${args.batchId}`);
  console.log(`log_file：${args.logFile}`);

  let cancelled = false;
  process.on('SIGTERM', () => {
    cancelled = true;
    console.log('\n[!] 收到 SIGTERM，正在清理...');
  });

  const failures: string[] = [];

  for (const source of targets) {
    if (cancelled) break;
    const started = Date.now();
    upsertGame(db, { code: source.code, name: source.name, source: source.source });

    const draws: NormalizedDraw[] = [];

    try {
      for await (const draw of source.fetchAll({ replay: args.replay, batchId: args.batchId })) {
        if (cancelled) break;
        draws.push(draw);
      }
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：${msg}`);
      failures.push(source.code);
      continue;
    }

    if (cancelled) break;

    if (draws.length === 0) {
      console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：空响应`);
      failures.push(source.code);
      continue;
    }

    upsertDraws(db, draws, args.batchId);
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

  db.close();

  if (cancelled) {
    process.exitCode = 1;
    finishJob(args, 'cancelled', null, 1);
  } else if (failures.length > 0) {
    console.error(`\n以下彩种未完成：${failures.join(', ')}`);
    process.exitCode = 1;
    finishJob(args, 'failed', failures.join(','), 1);
  } else {
    finishJob(args, 'done', null, 0);
  }
}

function finishJob(args: Args, status: 'done' | 'failed' | 'cancelled', error: string | null, exitCode: number): void {
  if (!args.jobId) return;
  try {
    const db = openDb(args.dbPath);
    const update: JobStatusUpdate = {
      status,
      finishedAt: new Date().toISOString(),
      exitCode,
      error,
    };
    updateJobStatus(db, args.jobId, update);
    db.close();
  } catch (e) {
    console.error(`[!] 更新 jobs 失败：${(e as Error).message}`);
  }
}

main().catch((err) => {
  console.error(err);
  const args = parseArgs(process.argv.slice(2));
  finishJob(args, 'failed', (err as Error).message ?? String(err), 1);
  process.exitCode = 1;
});