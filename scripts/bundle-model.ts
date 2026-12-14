// 把本地训练产物打包成可上传的模型 ZIP。
//
// 用法：
//   npm run model:bundle -- ssq
//   npm run model:bundle -- ssq --out D:/backup/ssq-model.zip
//   npm run model:bundle -- ssq --zone special      （打包特别号区模型）
//
// 产物默认写到 data/models/lottery-model-<彩种>[-special]-<时间>.zip，
// 上传到服务器的 /admin/train 页面即可导入。

import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadEnvFiles } from '../src/lib/mcp/load-env';
import { GAME_META } from '../src/lib/predict/game-meta';
import { MODELS_DIR, type ModelZone } from '../src/lib/predict/model-paths';
import { exportModelBundle, ModelBundleError } from '../src/lib/train/model-bundle';
import type { GameCode } from '../app/lib/games';

function usage(): string {
  return [
    '用法：npm run model:bundle -- <彩种> [--out <zip 路径>] [--zone main|special]',
    `可用彩种：${Object.keys(GAME_META).join(' / ')}`,
    '',
    '示例：',
    '  npm run model:bundle -- ssq',
    '  npm run model:bundle -- ssq --zone special',
    '  npm run model:bundle -- ssq --out D:/backup/ssq-model.zip',
  ].join('\n');
}

function isKnownGame(code: string): code is GameCode {
  return Object.prototype.hasOwnProperty.call(GAME_META, code);
}

/** 20261209-1730，避免文件名里的空格与中文。 */
function stamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

interface ParsedArgs {
  gameCode: GameCode;
  zone: ModelZone;
  outputPath: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  let code: string | null = null;
  let output: string | null = null;
  let zone: ModelZone = 'main';

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--out') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out 需要提供一个输出路径');
      output = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--out=')) {
      output = arg.slice('--out='.length);
      if (output.length === 0) throw new Error('--out 需要提供一个输出路径');
      continue;
    }
    if (arg === '--zone') {
      const value = argv[index + 1];
      if (value !== 'main' && value !== 'special') {
        throw new Error('--zone 只支持 main / special');
      }
      zone = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--zone=')) {
      const value = arg.slice('--zone='.length).trim();
      if (value !== 'main' && value !== 'special') {
        throw new Error('--zone 只支持 main / special');
      }
      zone = value;
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`未知参数：${arg}`);
    if (code !== null) throw new Error('只能指定一个彩种');
    code = arg;
  }

  if (code === null) throw new Error('缺少彩种参数');
  if (!isKnownGame(code)) throw new Error(`未知彩种：${code}`);

  const now = new Date();
  const suffix = zone === 'special' ? '-special' : '';
  return {
    gameCode: code,
    zone,
    outputPath: output ?? path.join(MODELS_DIR, `lottery-model-${code}${suffix}-${stamp(now)}.zip`),
  };
}

function main(argv: string[]): number {
  loadEnvFiles();

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return argv.length === 0 ? 1 : 0;
  }

  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(`[model:bundle] ${error instanceof Error ? error.message : String(error)}`);
    console.error(usage());
    return 1;
  }

  try {
    const zip = exportModelBundle(parsed.gameCode, new Date(), parsed.zone);
    const outputDir = path.dirname(parsed.outputPath);
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(parsed.outputPath, zip);
    console.log(
      `[model:bundle] ${parsed.gameCode}（${parsed.zone === 'special' ? '特别号区' : '主号区'}）`
      + `模型已打包：${parsed.outputPath}（${zip.length} 字节）`,
    );
    console.log('[model:bundle] 把该 ZIP 上传到服务器 /admin/train 页面即可导入。');
    return 0;
  } catch (error) {
    if (error instanceof ModelBundleError) {
      console.error(`[model:bundle] ${error.code}: ${error.message}`);
    } else {
      console.error('[model:bundle] 打包失败：', error);
    }
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
