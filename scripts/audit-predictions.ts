// 审计：各彩种的预测到底是不是「真算」出来的。
//
// 逐彩种跑真实预测管线（runPredict），检查：
//   · 三个分支（贝叶斯 / 马尔可夫 / 深度学习）各自的版本与权重；
//   · 单号评分是不是**非均匀**（均匀 = 走了兜底/假数据）；
//   · 组合号码的个数、范围、去重规则是否符合该彩种规则；
//   · 特别号区（蓝球 / 后区 / 末位）的范围与个数。
//
// 用法：npx tsx scripts/audit-predictions.ts
import { loadEnvFiles } from '../src/lib/mcp/load-env';
import { runPredict, DEFAULT_WEIGHT_CONFIG } from '../src/lib/predict/run-predict';
import { GAME_META } from '../src/lib/predict/game-meta';
import { getGameDefinition } from '../src/lib/lottery/catalog';
import { modelPath, zoneModelPath } from '../src/lib/predict/model-paths';
import { modelFilesPresent } from '../src/lib/predict/model-versions';
import { readTrainingMeta } from '../src/lib/predict/tf';
import { pool } from '../src/lib/db/client';

// 服务器上跑时，数据库配置在配置文件里（systemd 的 EnvironmentFile / .env），
// 脚本不经过 Next.js —— 必须自己把配置读进 process.env。
loadEnvFiles();

interface AuditRow {
  code: string;
  name: string;
  draws: number;
  mainModel: boolean;
  specialModel: boolean;
  bayes: string;
  markov: string;
  dl: string;
  weights: string;
  scoreSpread: string;
  uniform: boolean;
  combo: string;
  special: string;
  positions: string;
  problems: string[];
}

function spreadOf(scores: number[]): { spread: number; uniform: boolean } {
  if (scores.length === 0) return { spread: 0, uniform: true };
  const max = Math.max(...scores);
  const min = Math.min(...scores);
  const spread = max - min;
  return { spread, uniform: spread < 1e-9 };
}

async function countDraws(code: string): Promise<number> {
  const [rows] = await pool.query('SELECT COUNT(*) AS n FROM draws WHERE game_code = ?', [code]);
  return Number((rows as Array<{ n: number | string }>)[0]?.n ?? 0);
}

const codes = Object.keys(GAME_META);
const rows: AuditRow[] = [];

for (const code of codes) {
  const meta = GAME_META[code]!;
  const problems: string[] = [];

  const resp = await runPredict(pool, code as never, DEFAULT_WEIGHT_CONFIG);
  if (!resp.ok) {
    rows.push({
      code, name: meta.name, draws: 0, mainModel: false, specialModel: false,
      bayes: '-', markov: '-', dl: '-', weights: '-', scoreSpread: '-', uniform: true,
      combo: '-', special: '-', positions: '-',
      problems: [`预测失败：${resp.error}`],
    });
    continue;
  }

  const scores = resp.perNumberScores.map((s) => s.score);
  const { spread, uniform } = spreadOf(scores);
  if (uniform) problems.push('主号评分完全均匀 —— 没在真算');

  // 组合规则校验
  const top = resp.topCombinations[0];
  if (!top) {
    problems.push('没有生成任何组合');
  } else {
    const main = top.combo;
    if (main.length !== meta.mainPick) {
      problems.push(`组合主号个数 ${main.length} ≠ 规则 ${meta.mainPick}`);
    }
    const min = Math.min(...main);
    const max = Math.max(...main);
    if (min < meta.mainMin || max > meta.mainMax) {
      problems.push(`组合主号越界：${min}-${max}，规则 ${meta.mainMin}-${meta.mainMax}`);
    }
    if (!meta.allowRepeats && new Set(main).size !== main.length) {
      problems.push('组合主号出现重复（该彩种不允许）');
    }
  }

  // 特别号区
  let specialText = '（无特别号区）';
  if (resp.special) {
    const sp = resp.special;
    specialText = `${sp.label} ${sp.min}-${sp.max} 每期 ${sp.pickCount} 个 · 推荐 ${sp.topPicks.join(' ')}`;
    if (meta.specialMin !== null && (sp.min !== meta.specialMin || sp.max !== meta.specialMax)) {
      problems.push(`特别号范围 ${sp.min}-${sp.max} ≠ 目录 ${meta.specialMin}-${meta.specialMax}`);
    }
    if (sp.pickCount !== meta.specialPick) {
      problems.push(`特别号个数 ${sp.pickCount} ≠ 目录 ${meta.specialPick}`);
    }
    const spScores = sp.perNumberScores.map((s) => s.score);
    if (spreadOf(spScores).uniform) problems.push('特别号评分完全均匀 —— 没在真算');
    if (sp.topPicks.length !== sp.pickCount) {
      problems.push(`推荐特别号个数 ${sp.topPicks.length} ≠ ${sp.pickCount}`);
    }
    if (new Set(sp.topPicks).size !== sp.topPicks.length) {
      problems.push('推荐特别号有重复');
    }
    if (top && sp.topPicks.some((n) => n < sp.min || n > sp.max)) {
      problems.push('推荐特别号越界');
    }
  }

  // 按位彩种的位分布
  let positions = '（袋模型）';
  if (resp.perPositionScores && resp.perPositionScores.length > 0) {
    positions = `${resp.perPositionScores.length} 位`;
    if (resp.perPositionScores.length !== meta.mainPick) {
      problems.push(`按位块数 ${resp.perPositionScores.length} ≠ 主号个数 ${meta.mainPick}`);
    }
    for (const p of resp.perPositionScores) {
      if (spreadOf(p.perNumberScores.map((s) => s.score)).uniform) {
        problems.push(`第 ${p.position} 位评分均匀 —— 没在真算`);
      }
    }
  } else if (meta.positional) {
    problems.push('该彩种应按位建模，但没有按位分数');
  }

  const mainModel = modelFilesPresent(modelPath(code));
  const specialModel = meta.specialMin !== null && modelFilesPresent(zoneModelPath(code, 'special'));
  if (!mainModel) problems.push('没有主号区模型文件（深度学习分支走均匀兜底）');
  // 模型文件在、但分支仍然是 fallback → 模型加载失败 / 输出 NaN / 形状不符 /
  // **编码方式不匹配**（数字型彩种的老袋模型 vs 现在的按位模型）。
  // 这种模型会被推理端降级成均匀分布，不会再污染预测 —— 但需要重新训练。
  if (mainModel && resp.providerVersions.dl === 'fallback') {
    const modelArch = readTrainingMeta(modelPath(code))?.arch ?? 'bag';
    const expectedArch = meta.positional ? 'positional' : 'bag';
    problems.push(
      modelArch !== expectedArch
        ? `主号区模型是**旧的${modelArch === 'bag' ? '袋模型' : '按位模型'}**，`
          + `与当前${expectedArch === 'positional' ? '按位' : '袋'}建模不匹配 —— 已降级为均匀兜底，`
          + '必须用现在的代码重新训练'
        : '主号区模型文件存在但**不可用**（加载失败或输出 NaN/形状不符）—— 已降级为均匀兜底，需重新训练',
    );
  }
  if (meta.specialMin !== null && !specialModel) {
    problems.push('没有特别号区模型文件（该区深度学习分支走两路融合）');
  }
  if (specialModel && resp.special && resp.special.providerVersions.dl === 'fallback') {
    problems.push('特别号区模型文件存在但**不可用**（加载失败或输出 NaN/形状不符）—— 已降级，需重新训练');
  }

  rows.push({
    code,
    name: getGameDefinition(code)?.name ?? code,
    draws: await countDraws(code),
    mainModel,
    specialModel,
    bayes: resp.providerVersions.bayes,
    markov: resp.providerVersions.markov,
    dl: resp.providerVersions.dl,
    weights: `贝 ${resp.weightsUsed.bayes.toFixed(2)} / 马 ${resp.weightsUsed.markov.toFixed(2)} / 深 ${resp.weightsUsed.dl.toFixed(2)}`,
    scoreSpread: spread.toFixed(4),
    uniform,
    combo: top ? `${top.combo.join(' ')}${top.special?.length ? ' + ' + top.special.join(' ') : ''}` : '-',
    special: specialText,
    positions,
    problems,
  });
}

console.log('='.repeat(110));
for (const r of rows) {
  console.log(`\n【${r.name} ${r.code}】 开奖 ${r.draws} 期 · 主号模型 ${r.mainModel ? '有' : '无'} · 特别号模型 ${r.specialModel ? '有' : '无'}`);
  console.log(`  分支版本: 贝叶斯 ${r.bayes} / 马尔可夫 ${r.markov} / 深度学习 ${r.dl}`);
  console.log(`  实际权重: ${r.weights}`);
  console.log(`  单号评分极差: ${r.scoreSpread}${r.uniform ? '  ← 均匀（未真算）' : ''}`);
  console.log(`  建模方式: ${r.positions}`);
  console.log(`  Top1 组合: ${r.combo}`);
  console.log(`  ${r.special}`);
  if (r.problems.length) {
    console.log('  ⚠ 问题:');
    for (const p of r.problems) console.log(`     - ${p}`);
  } else {
    console.log('  ✓ 无异常');
  }
}
console.log('\n' + '='.repeat(110));
const total = rows.length;
const bad = rows.filter((r) => r.problems.length > 0).length;
const withMainModel = rows.filter((r) => r.mainModel).map((r) => r.code);
const withSpecialModel = rows.filter((r) => r.specialModel).map((r) => r.code);
const dlFallback = rows.filter((r) => r.dl === 'fallback').map((r) => r.code);
console.log(`共 ${total} 个彩种，${bad} 个存在异常。`);
console.log(`主号区已有模型：${withMainModel.length ? withMainModel.join('、') : '（无）'}`);
console.log(`特别号区已有模型：${withSpecialModel.length ? withSpecialModel.join('、') : '（无）'}`);
console.log(`深度学习走均匀兜底（没有模型文件）：${dlFallback.length ? dlFallback.join('、') : '（无）'}`);
console.log('');
console.log('要让全部彩种都用上深度学习分支，需要训练：');
console.log('  · 主号区：ssq / 3d / pl3 / pl5 / qxc / dlt / qlc / kl8（8 次）');
console.log('  · 特别号区：ssq(蓝球) / dlt(后区) / qlc(特别号) / qxc(末位)（4 次）');
console.log('  后台「模型训练」页逐个点「开始训练」/「训练特别号模型」即可。');

await pool.end();
