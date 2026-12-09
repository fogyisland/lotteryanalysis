import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { pool } from '../lib/db/client';
import { firstRow, toMySQLDatetime } from '../lib/db/util';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert';
import { SOURCES } from '../lib/sources/registry';
import type { NormalizedDraw } from '../lib/sources/types';
import { randomUUID, insertJob, updateJobStatus, getJob } from '../lib/jobs/db';
import type { JobStatusUpdate } from '../lib/jobs/db';
import { reportCollectResults, isScheduledTrigger, type GameCollectResult } from '../lib/notify/collect-report';

interface Args {
  replay: boolean;
  games: string[] | null;
  batchId: string;
  logFile: string;
  jobId: string | null;
  /** 非 replay 模式下每个彩种最多抓取的期数；null 表示全量 */
  maxDraws: number | null;
}

const DEFAULT_RECENT_DRAWS = 3;

function parseArgs(argv: string[]): Args {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const batchId = argv.find((a) => a.startsWith('--batch-id='))?.slice('--batch-id='.length);
  const logFile = argv.find((a) => a.startsWith('--log-file='))?.slice('--log-file='.length);
  const jobId = argv.find((a) => a.startsWith('--job-id='))?.slice('--job-id='.length);
  const recentArg = argv.find((a) => a.startsWith('--recent='))?.slice('--recent='.length);
  const recent = recentArg === undefined ? DEFAULT_RECENT_DRAWS : Number(recentArg);
  const replay = argv.includes('--replay');
  return {
    replay,
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    batchId: batchId ?? randomUUID(),
    logFile: logFile ?? `data/raw/.log/${randomUUID()}.log`,
    jobId: jobId ?? null,
    // 回放用于从存档完整重建，不受「最近 N 期」限制
    maxDraws: replay || argv.includes('--full')
      ? null
      : Number.isFinite(recent) && recent >= 1
        ? Math.floor(recent)
        : DEFAULT_RECENT_DRAWS,
  };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

let logStream: WriteStream | null = null;

/**
 * 把 process.stdout.write 同时镜像到 log 文件。
 * stdout 是 TTY 时不镜像，避免双重输出；子进程 spawn 时 stdio.piped 不带 TTY，镜像生效。
 */
function teeStdout(logPath: string): void {
  mkdirSync(dirname(logPath), { recursive: true });
  logStream = createWriteStream(logPath, { flags: 'a' });
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown) = (chunk: string | Buffer | Uint8Array): boolean => {
    // shutdown 之后流已关闭，迟到的输出只写 stdout，避免 write-after-end 抛错。
    logStream?.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
    return orig(chunk);
  };
}

/**
 * 结束日志流与连接池。
 *
 * mysql2 池中的空闲连接和打开的写流都会挂住事件循环：后台采集是以 detached
 * 子进程启动的，不主动释放就会在每次采集后残留一个持有数据库连接的进程。
 */
async function shutdown(): Promise<void> {
  if (logStream) {
    const stream = logStream;
    logStream = null;
    await new Promise<void>((resolve) => stream.end(() => resolve()));
  }
  await pool.end();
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
    await finishJob(args, 'failed', 'no_targets', 1);
    return;
  }

  console.log(`数据库：MySQL pool${args.replay ? '（从存档回放）' : ''}`);
  console.log(`batch_id：${args.batchId}`);
  console.log(`log_file：${args.logFile}`);
  console.log(
    args.maxDraws === null
      ? '抓取范围：全量历史'
      : `抓取范围：每个彩种最近 ${args.maxDraws} 期（历史数据请用 ZIP 导入）`,
  );

  let cancelled = false;
  process.on('SIGTERM', () => {
    cancelled = true;
    console.log('\n[!] 收到 SIGTERM，正在清理...');
  });

  const failures: string[] = [];
  const results: GameCollectResult[] = [];

  for (const source of targets) {
    if (cancelled) break;
    const started = Date.now();
    await upsertGame(pool, { code: source.code, name: source.name, source: source.source });

    const draws: NormalizedDraw[] = [];

    try {
      for await (const draw of source.fetchAll({
        replay: args.replay,
        batchId: args.batchId,
        maxDraws: args.maxDraws ?? undefined,
      })) {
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

    const totalBefore = await countDraws(pool, source.code);
    await upsertDraws(draws, args.batchId);
    await backfillFirstIssueDate(pool, source.code);

    const total = await countDraws(pool, source.code);
    const newCount = total - totalBefore;
    let latest: GameCollectResult['latest'] = null;
    if (newCount > 0) {
      const [latestRows] = await pool.query(
        'SELECT issue, draw_date, numbers_main, numbers_special FROM draws WHERE game_code=? ORDER BY draw_date DESC LIMIT 1',
        [source.code],
      );
      const row = firstRow<{
        issue: string; draw_date: string; numbers_main: string; numbers_special: string;
      }>(latestRows);
      if (row) {
        latest = {
          issue: row.issue,
          drawDate: row.draw_date,
          numbersMain: JSON.parse(row.numbers_main).map(Number),
          numbersSpecial: JSON.parse(row.numbers_special).map(Number),
        };
      }
    }
    results.push({ gameCode: source.code, gameName: source.name, newCount, latest });
    const [earliestRows] = await pool.query(
      'SELECT min(draw_date) AS d FROM draws WHERE game_code=?',
      [source.code],
    );
    const earliest = firstRow<{ d: string | null }>(earliestRows);
    const secs = ((Date.now() - started) / 1000).toFixed(1);

    console.log(
      `✓ ${source.name.padEnd(6)} 本次 ${fmt(draws.length).padStart(7)} 期 ` +
      `| 库内 ${fmt(total).padStart(7)} 期 | 最早 ${earliest?.d ?? '—'} | ${secs}s`,
    );
  }

  const [grandRows] = await pool.query('SELECT count(*) AS c FROM draws', []);
  const grand = firstRow<{ c: number }>(grandRows) ?? { c: 0 };
  console.log(`\n合计 ${fmt(grand.c)} 期`);

  // 采集结果通知（best-effort，任何失败不影响任务状态）
  try {
    const job = args.jobId ? await getJob(args.jobId) : null;
    await reportCollectResults(pool, {
      results,
      failures,
      scheduled: isScheduledTrigger(job),
    });
  } catch (e) {
    console.error(`[!] 发送采集通知失败：${(e as Error).message}`);
  }

  if (cancelled) {
    process.exitCode = 1;
    await finishJob(args, 'cancelled', null, 1);
  } else if (failures.length > 0) {
    console.error(`\n以下彩种未完成：${failures.join(', ')}`);
    process.exitCode = 1;
    await finishJob(args, 'failed', failures.join(','), 1);
  } else {
    await finishJob(args, 'done', null, 0);
  }
}

async function finishJob(args: Args, status: 'done' | 'failed' | 'cancelled', error: string | null, exitCode: number): Promise<void> {
  if (!args.jobId) return;
  try {
    const update: JobStatusUpdate = {
      status,
      finishedAt: toMySQLDatetime(new Date().toISOString()),
      exitCode,
      error,
    };
    await updateJobStatus(args.jobId, update);
  } catch (e) {
    console.error(`[!] 更新 jobs 失败：${(e as Error).message}`);
  }
}

main()
  .catch(async (err) => {
    console.error(err);
    const args = parseArgs(process.argv.slice(2));
    await finishJob(args, 'failed', (err as Error).message ?? String(err), 1);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await shutdown();
    } catch (err) {
      console.error(`[!] 释放数据库连接失败：${(err as Error).message}`);
    }
  });
