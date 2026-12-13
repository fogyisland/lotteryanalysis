// test/setup/env-dotenv-parity.test.ts
//
// 解析器与 **dotenv（Next.js 实际用的那个）** 的行为对照。
//
// 为什么必须一致：同一份 .env 被 Next.js 的加载器读进 process.env，
// 也被应用自己读（readEnvFile）。而 getPoolConfig 的优先级是
// **process.env > 文件** —— 两边读出的值不一样，就会出现
// 「页面上显示的是 A、实际连库用的是 B」这种极难查的问题。
//
// 这里的对照物是 @next/env 内置的 dotenv 16.3.1（**真家伙**，不是模仿）。
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnvFile } from '../../src/lib/db/setup-config';

/** 用 @next/env 的加载器读一份 .env，返回它看到的键值对。 */
async function dotenvReads(content: string): Promise<Record<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'env-parity-'));
  try {
    writeFileSync(join(dir, '.env'), content, 'utf8');
    const { loadEnvConfig } = await import('@next/env');
    // 先清干净，避免宿主进程的环境变量干扰
    // （注意用 'PARITY' 前缀而不是 'PARITY_'：下面有用例的键名带点/短横线）
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('PARITY')) delete process.env[key];
    }
    // forceReload=true：loadEnvConfig 会缓存首次结果，不强制重载的话
    // 第二次调用会直接返回上一次的（换目录也没用）。
    loadEnvConfig(dir, false, console, true);
    const out: Record<string, string> = {};
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('PARITY')) out[key] = process.env[key] ?? '';
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('与 dotenv 的行为对照', () => {
  const lines: Array<[string, string]> = [
    ['普通值', 'PARITY_A=simple'],
    ['带引号的双引号形式', 'PARITY_A="double"'],
    ['带引号的单引号形式', "PARITY_A='single'"],
    ['反引号形式', 'PARITY_A=`backtick`'],
    ['值里含 #', 'PARITY_A=my#pass'],
    ['值里含 #（前面有空格）', 'PARITY_A=my #pass'],
    ['引号后的行尾注释', 'PARITY_A="abc" # note'],
    ['单引号后的行尾注释', "PARITY_A='abc' # note"],
    ['引号内的 #', 'PARITY_A="my #pass"'],
    ['空值', 'PARITY_A='],
    ['值里含等号', 'PARITY_A=a=b'],
    ['导出前缀', 'export PARITY_A=exported'],
    ['键名带点', 'PARITY.A=dotkey'],
    ['键名带短横线', 'PARITY-A=dashkey'],
    ['非法键名（空格）', 'BAD KEY=1'],
    ['非 ASCII 键名', '好=2'],
    ['无值号', '=novalue'],
    ['尾随空格保留', "PARITY_A='trailing '"],
    ['等号后有空格', 'PARITY_A= value'],
    ['冒号分隔', 'PARITY_A: value'],
    ['冒号分隔带引号', 'PARITY_A: "value"'],
    ['未加引号的空格值', 'PARITY_A=value with spaces'],
    ['未加引号的尾部空格', 'PARITY_A=value   '],
    ['冒号后没空格（dotenv 不认）', 'PARITY_A:value'],
    ['只有键名没有值', 'PARITY_A'],
    ['多行双引号值', 'PARITY_A="line1\nline2"'],
    ['多行单引号值', "PARITY_A='line1\nline2'"],
    ['引号后跟杂字（dotenv 不认这行）', 'PARITY_A="abc"xyz'],
    ['值里有转义的引号', 'PARITY_A="a\\"b"'],
    // ⚠ 未闭合引号：早先的实现会把**从这一行到文件末尾的所有键**都吞掉
    // （SETUP_COMPLETED 被吞 → 站点永远停在 /setup）。
    ['未闭合引号（后面还有键）', 'PARITY_A="oops\nPARITY_B=2'],
    ['未闭合单引号（后面还有键）', "PARITY_A='oops\nPARITY_B=2"],
    ['跨行值后面跟杂字', 'PARITY_A="l1\nl2"xyz\nPARITY_B=2'],
  ];

  for (const [label, line] of lines) {
    it(`${label}：两边读出的键值对完全一致`, async () => {
      const mine = parseEnvFile(line);
      const theirs = await dotenvReads(line);
      // ⚠ 比对**整个键集合**，不只比 PARITY_A：
      // 早先只比一个键 → 「B 键被吞掉」这类问题根本测不出来
      // （而吞掉 SETUP_COMPLETED 会让站点永远停在 /setup）。
      const mineKeys = Object.keys(mine).filter((k) => k.startsWith('PARITY')).sort();
      const theirKeys = Object.keys(theirs).filter((k) => k.startsWith('PARITY')).sort();
      expect(mineKeys, `键集合不一致（本模块 ${JSON.stringify(mineKeys)} vs dotenv ${JSON.stringify(theirKeys)}）`)
        .toEqual(theirKeys);
      for (const key of theirKeys) {
        expect(mine[key], `键 ${key} 的值不一致`).toBe(theirs[key]);
      }
    });
  }

  it('含 $ 的值：写出去的格式能被 dotenv 原样读回', async () => {
    const { formatEnvValue } = await import('../../src/lib/db/setup-config');
    const value = 'pa$ss';
    const line = `PARITY_A=${formatEnvValue(value)}`;
    expect(await dotenvReads(line)).toEqual({ PARITY_A: value });
  });
});
