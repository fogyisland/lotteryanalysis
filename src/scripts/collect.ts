import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { pool } from '../lib/db/client';
import { firstRow, toMySQLDatetime } from '../lib/db/util';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert';
import { SOURCES } from '../lib/sources/registry';
import type { NormalizedDraw } from '../lib/sources/types';
import { insertJob, updateJobStatus, getJob } from '../lib/jobs/db';
import type { JobStatusUpdate } from '../lib/jobs/db';
import { reportCollectResults, isScheduledTrigger, type GameCollectResult } from '../lib/notify/collect-report';
import { parseCollectArgs, type CollectArgs } from '../lib/collect/args';
import { getProxyConfig } from '../lib/settings';
import { setFetchProxy, getFetchProxy, closeFetchProxy, setProxyScopes } from '../lib/http';
import { maskProxyUrl } from '../lib/proxy';
import { getGameDefinition, drawMomentOfToday } from '../lib/lottery/catalog';
import { judgeEmptyResponse } from '../lib/lottery/collect-outcome';
import { writeAudit } from '../lib/audit';
import type { GameCode } from '../../app/lib/games';

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * 判定空响应时用的「现在」。
 *
 * 生产环境永远用真实时间。`LOTTERY_NOW`（本地时区的 ISO 时间）是给测试和排障
 * 用的钩子：空响应的三态判定依赖开奖时间表，不固定时钟的话结论会随运行时刻
 * 变化——同一个用例在 21:25 之前跑是「尚未开奖」，之后跑就是「抓取失败」。
 *
 * 生产构建（NODE_ENV=production）直接忽略这个变量：它在服务器上没有任何用处，
 * 却可能被误设或误传，进而改变空响应的判定。开发和测试环境才认。
 *
 * 只影响三态判定，不影响任务记录里的时间戳（那些要写真实时间）。
 */
function judgementNow(): Date {
  const override = process.env.LOTTERY_NOW;
  if (!override) return new Date();
  if (process.env.NODE_ENV === 'production') {
    console.error('[collect] 生产环境忽略 LOTTERY_NOW（该变量只用于测试与排障）');
    return new Date();
  }
  const parsed = new Date(override);
  if (Number.isNaN(parsed.getTime())) {
    console.error(`[collect] LOTTERY_NOW 不是合法时间：${override}，改用真实时间`);
    return new Date();
  }
  return parsed;
}

let logStream: WriteStream | null = null;

/**
 * 把 process.stdout.write 同时镜像到 log 文件。
 * stdout 是 TTY 时不镜像，避免双重输出；子进程 spawn 时 stdio.piped 不带 TTY，镜像生效。
 */
/**
 * 把 stdout **与 stderr** 一起镜像到日志文件。
 *
 * 两个都要：采集是以 detached 子进程跑的，父进程不读它的管道 ——
 * 管道缓冲写满（约 64 KB）子进程就会**永久阻塞**。所以父进程一律
 * `stdio: 'ignore'`，输出由这里落到文件（stderr 也要，否则报错信息就丢了）。
 */
function teeStdout(logPath: string): void {
  mkdirSync(dirname(logPath), { recursive: true });
  logStream = createWriteStream(logPath, { flags: 'a' });
  for (const stream of [process.stdout, process.stderr]) {
    const orig = stream.write.bind(stream);
    (stream.write as unknown) = (chunk: string | Buffer | Uint8Array): boolean => {
      // shutdown 之后流已关闭，迟到的输出只写 stdout，避免 write-after-end 抛错。
      logStream?.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
      return orig(chunk);
    };
  }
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
  const args = parseCollectArgs(process.argv.slice(2));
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

  // 抓取代理：优先用后台设置的（运行期可改），没有就用环境变量
  // LOTTERY_FETCH_PROXY（服务器级默认，写在 .env 里）。
  //
  // 为什么放在这里设置：抓取全走 src/lib/http.ts 的 fetchJson/fetchJsonp，
  // 那里是唯一的出网口 —— 在这里设一次，下面 8 个彩种全走代理。
  const proxyConfig = await getProxyConfig(pool);
  setFetchProxy(proxyConfig.url);
  setProxyScopes(proxyConfig.scopes);
  const effectiveProxy = getFetchProxy();
  console.log(
    effectiveProxy
      ? `抓取代理：${maskProxyUrl(effectiveProxy)}（数据库设置：${proxyConfig.url ? '有' : '无'}，环境变量：${process.env.LOTTERY_FETCH_PROXY ? '有' : '无'}，范围：${proxyConfig.scopes.join('、') || '（无）'}）`
      : '抓取代理：直连',
  );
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
  // results 收集每个彩种的三态结果（抓到了 / 本期无数据 / 失败），
  // 既用于写审计日志，也用于把「没抓到」和「今天没数据」分开。
  const results: GameCollectResult[] = [];

  for (const source of targets) {
    if (cancelled) break;
    const started = Date.now();
    await upsertGame(pool, { code: source.code, name: source.name, source: source.source });

    const definition = getGameDefinition(source.code);
    const now = judgementNow();
    const drawAt = definition ? drawMomentOfToday(definition.drawSchedule, now) : null;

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
      results.push({
        gameCode: source.code,
        gameName: source.name,
        newCount: 0,
        fetched: 0,
        outcome: 'failed',
        reason: `抓取异常：${msg}`,
        drawAt: drawAt ? drawAt.toISOString() : null,
        latest: null,
      });
      continue;
    }

    if (cancelled) break;

    if (draws.length === 0) {
      // 空响应要区分「今天本来就没有这一期」和「数据源出问题了」——
      // 早先一律记成失败，夜里跑「抓今天」必然误报。
      const judged = judgeEmptyResponse(definition, now, drawAt);
      if (judged.outcome === 'failed') {
        console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：${judged.reason}`);
        failures.push(source.code);
      } else {
        console.log(`· ${source.name}（${source.code}）本期无数据：${judged.reason}`);
      }
      results.push({
        gameCode: source.code,
        gameName: source.name,
        newCount: 0,
        fetched: 0,
        outcome: judged.outcome,
        reason: judged.reason,
        drawAt: drawAt ? drawAt.toISOString() : null,
        latest: null,
      });
      continue;
    }

    const totalBefore = await countDraws(pool, source.code);
    await upsertDraws(draws, args.batchId);
    await backfillFirstIssueDate(pool, source.code);

    const total = await countDraws(pool, source.code);
    const newCount = total - totalBefore;

    // 新一期入库后立刻给「待打分」的模型版本预测补分。
    //
    // 之前补分只在用户下一次点「生成号码分析」时发生 —— 开奖后没人再预测，
    // 那期就永远停在「待开奖」，排行榜与逐期对比都缺一格。这里把补分挂到
    // 采集收尾（每日调度与手动采集都会走到），评测窗口才真正连续。
    // 失败只打日志：补分是附加信息，不能拖垮采集任务。
    if (newCount > 0) {
      try {
        const { evaluatePendingPredictions } = await import('../lib/predict/version-eval');
        const scored = await evaluatePendingPredictions(pool, source.code as GameCode);
        if (scored > 0) console.log(`· ${source.name} 已给 ${scored} 条模型版本预测补分`);
      } catch (error) {
        console.error(`[!] ${source.code} 模型版本补分失败（不影响采集）：`, error);
      }
    }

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
    results.push({
      gameCode: source.code,
      gameName: source.name,
      newCount,
      fetched: draws.length,
      outcome: 'fetched',
      reason: `抓到 ${draws.length} 期，新增 ${newCount} 期`,
      drawAt: drawAt ? drawAt.toISOString() : null,
      latest,
    });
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

  // 计划刷新的审计记录：写清每个彩种的三态结果（抓到了 / 本期无数据 / 失败）。
  // 只有由采集计划触发时才写——手动重跑不是「计划刷新」，不污染审计日志。
  if (args.planCode) {
    try {
      await writeAudit(pool, {
        actorId: null,
        actorEmail: 'scheduler',
        action: 'collect_plan_run',
        targetType: 'collect_plan',
        targetId: args.planCode,
        detail: JSON.stringify({
          planCode: args.planCode,
          at: new Date().toISOString(),
          summary: {
            fetched: results.filter((r) => r.outcome === 'fetched').length,
            noData: results.filter((r) => r.outcome === 'no_data').length,
            failed: results.filter((r) => r.outcome === 'failed').length,
            totalNew: results.reduce((s, r) => s + r.newCount, 0),
          },
          games: results.map((r) => ({
            gameCode: r.gameCode,
            gameName: r.gameName,
            outcome: r.outcome,
            fetched: r.fetched,
            newCount: r.newCount,
            drawAt: r.drawAt,
            reason: r.reason,
          })),
        }),
      });
    } catch (e) {
      console.error(`[!] 写入计划刷新审计失败：${(e as Error).message}`);
    }
  }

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
  // 代理连接在 main() 的 finally 里关（出错路径也要关 —— 否则进程永不退出）。
}

async function finishJob(args: CollectArgs, status: 'done' | 'failed' | 'cancelled', error: string | null, exitCode: number): Promise<void> {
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
    const args = parseCollectArgs(process.argv.slice(2));
    await finishJob(args, 'failed', (err as Error).message ?? String(err), 1);
    process.exitCode = 1;
  })
  .finally(async () => {
    // ⚠ 代理连接必须在 **finally** 里关（原来只在 main() 末尾关）：
    // main() 一旦抛错（数据库错误等），代理 agent 会一直持有 socket →
    // **node 进程永不退出** → 调度器那边看到的是「这个采集任务一直卡在 running」，
    // 而任务行其实已经被标成 failed 了。
    try {
      await closeFetchProxy();
    } catch (err) {
      console.error(`[!] 关闭代理连接失败：${(err as Error).message}`);
    }
    try {
      await shutdown();
    } catch (err) {
      console.error(`[!] 释放数据库连接失败：${(err as Error).message}`);
    }
  });
