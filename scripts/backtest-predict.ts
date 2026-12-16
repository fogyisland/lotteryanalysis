// 预测滚动回测（命令行）：对比「基线融合」与「基线 + 回测奖惩」。
//
// 严格 walk-forward：评估最近 N 期里的每一期时，只用该期之前的历史计算
// 贝叶斯 / 马尔可夫预测与奖惩残差，再用该期真实开奖计算 Brier / 期望命中 /
// 实际命中。不含任何前视数据，因此可以直接回答「奖惩机制有没有用」。
//
// 用法：
//   npm run backtest:predict -- ssq
//   npm run backtest:predict -- kl8 --periods=200 --lookback=50 --decay=50 --reward=0.5 --penalty=0.5
//   npm run backtest:predict -- dlt --game=dlt --periods=100 --no-reward
import { loadEnvFiles } from '../src/lib/mcp/load-env';
import { pool } from '../src/lib/db/client';
import { GAME_META, resolveBetPickCount } from '../src/lib/predict/game-meta';
import { getTrustedHistoryFrom } from '../src/lib/lottery/catalog';
import { rollingBacktest } from '../src/lib/predict/backtest';
import type { GameCode } from '../app/lib/games';

loadEnvFiles();

interface CliArgs {
  gameCode: string;
  periods: number;
  lookback: number;
  decay: number;
  reward: number;
  penalty: number;
  disabled: boolean;
  historyLimit: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    gameCode: 'ssq',
    periods: 100,
    lookback: 50,
    decay: 50,
    reward: 0.5,
    penalty: 0.5,
    disabled: false,
    historyLimit: 1000,
  };
  let positionalGame: string | null = null;
  for (const raw of argv) {
    if (!raw.startsWith('--')) {
      if (!positionalGame) positionalGame = raw;
      continue;
    }
    const [flag, value] = raw.split('=', 2);
    const num = value === undefined ? Number.NaN : Number(value);
    switch (flag) {
      case '--game':
        if (value) args.gameCode = value;
        break;
      case '--periods':
        if (Number.isFinite(num) && num >= 2) args.periods = Math.floor(num);
        break;
      case '--lookback':
        if (Number.isFinite(num) && num >= 2) args.lookback = Math.floor(num);
        break;
      case '--decay':
        if (Number.isFinite(num) && num > 0) args.decay = num;
        break;
      case '--reward':
        if (Number.isFinite(num)) args.reward = Math.max(0, Math.min(1, num));
        break;
      case '--penalty':
        if (Number.isFinite(num)) args.penalty = Math.max(0, Math.min(1, num));
        break;
      case '--history':
        if (Number.isFinite(num) && num >= 10) args.historyLimit = Math.floor(num);
        break;
      case '--no-reward':
        args.disabled = true;
        break;
      default:
        break;
    }
  }
  if (positionalGame) args.gameCode = positionalGame;
  return args;
}

function parseNumbers(value: unknown): number[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item));
  } catch {
    return [];
  }
}

function formatDiff(value: { mean: number; z: number; n: number } | null): string {
  if (!value) return '—';
  const z = Number.isFinite(value.z) ? value.z.toFixed(2) : '∞';
  return `均值差 ${value.mean.toFixed(6)}（z=${z}，n=${value.n}）`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const meta = GAME_META[args.gameCode as GameCode];
  if (!meta) {
    console.error(`未知彩种：${args.gameCode}`);
    process.exitCode = 1;
    return;
  }

  const trustedFrom = getTrustedHistoryFrom(args.gameCode as GameCode);
  const [rows] = await pool.query(
    `SELECT numbers_main FROM (
       SELECT numbers_main, draw_date
       FROM draws
       WHERE game_code = ?${trustedFrom ? ' AND draw_date >= ?' : ''}
       ORDER BY draw_date DESC
       LIMIT ?
     ) recent
     ORDER BY draw_date ASC`,
    trustedFrom
      ? [args.gameCode, trustedFrom, args.historyLimit]
      : [args.gameCode, args.historyLimit],
  );
  const rowArr = rows as Array<{ numbers_main: string }>;
  const maxNum = meta.mainMax - meta.mainMin + 1;
  const draws = rowArr.map((row) =>
    parseNumbers(row.numbers_main)
      .filter((n) => n >= meta.mainMin && n <= meta.mainMax)
      .map((n) => n - meta.mainMin + 1),
  );
  if (draws.length < 3) {
    console.error(`历史数据不足（${draws.length} 期）`);
    process.exitCode = 1;
    return;
  }

  const positions = meta.positional ? meta.mainPick : 1;
  const betPick = resolveBetPickCount(meta);
  const summary = await rollingBacktest({
    gameCode: args.gameCode as GameCode,
    draws,
    maxNum,
    positions,
    drawPickCount: meta.mainPick,
    betPick,
    lookback: Math.min(args.periods, draws.length - 1),
    historyLimit: args.historyLimit,
    rewardPenalty: {
      enabled: !args.disabled,
      lookback: args.lookback,
      decay: args.decay,
      reward: args.reward,
      penalty: args.penalty,
    },
  });

  console.log(`彩种 ${args.gameCode} · 评估 ${summary.periods} 期（严格 walk-forward）`);
  console.log(`历史 ${draws.length} 期 · 号码池 ${maxNum} · 位数 ${positions} · 一注 ${betPick} 个号`);
  console.log(
    `奖惩配置：${summary.rewardPenalty.enabled ? '开启' : '关闭'}`
    + ` · 回看 ${summary.rewardPenalty.lookback} 期 · 衰减 ${summary.rewardPenalty.decay}`
    + ` · 奖励 ${summary.rewardPenalty.reward} · 惩罚 ${summary.rewardPenalty.penalty}`,
  );
  console.log('');
  console.log('                 Brier        期望命中      实际命中');
  console.log(
    `基线          ${summary.base.brier.toFixed(6)}  `
    + `  ${summary.base.expectedHits.toFixed(4)}      ${summary.base.actualHits.toFixed(4)}`,
  );
  console.log(
    `基线+奖惩     ${summary.adjusted.brier.toFixed(6)}  `
    + `  ${summary.adjusted.expectedHits.toFixed(4)}      ${summary.adjusted.actualHits.toFixed(4)}`,
  );
  console.log('');
  console.log(`Brier 差（奖惩 − 基线，负更好）：      ${formatDiff(summary.diff.brier)}`);
  console.log(`期望命中差（奖惩 − 基线，正更好）：    ${formatDiff(summary.diff.expectedHits)}`);
  console.log(`实际命中差（奖惩 − 基线，正更好）：    ${formatDiff(summary.diff.actualHits)}`);
}

main()
  .catch((error) => {
    console.error('backtest-predict 运行失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
