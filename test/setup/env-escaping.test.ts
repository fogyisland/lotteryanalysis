// test/setup/env-escaping.test.ts
//
// .env 的值转义：写进去再读回来必须**一字不差**，而且要跟另外三个解析器
// （Next.js 的 dotenv、systemd 的 EnvironmentFile）保持一致。
//
// 为什么重要：数据库密码里出现空格 / # / 引号 / 换行时，裸写 `KEY=value`
// 会被读坏 ——
//   · 尾随空格被 trim 吃掉 → 密码少了几个字符，连不上库；
//   · `my #pass` 被当成行尾注释截断 → 密码只剩 `my`；
//   · 含换行 → **配置文件结构被破坏**（后面的行变成独立的键）。
//
// 而这个文件同时被四个解析器读，规则必须一致（各自写一套解析器早晚会漂移）。
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseEnvFile,
  formatEnvValue,
  updateEnvFile,
} from '../../src/lib/db/setup-config';
import { parseEnvContent } from '../../src/lib/mcp/load-env';

describe('值转义（写 → 读往返）', () => {
  const cases: Array<[string, string]> = [
    ['普通值', 'simple'],
    ['含空格', 'has space'],
    ['含 # 号', 'my #pass'],
    ['含双引号', 'quote"inside'],
    ['含反斜杠', 'back\\slash'],
    ['含换行', 'new\nline'],
    ['含制表符', 'tab\there'],
    ['尾随空格', 'trailing '],
    ['前导空格', ' leading'],
    ['空字符串', ''],
    ['像注释的值', '#not-a-comment'],
    ['含等号', 'a=b'],
    ['中文与 emoji', '密码🔐中文'],
    ['含 $ 符号', 'pa$ss'],
    ['含 $ 与变量引用', 'pa${ss}word'],
    ['含 $ 与大括号', 'a$b}c'],
    ['含单引号', "it's"],
  ];

  for (const [label, value] of cases) {
    it(`${label}：写进去再读回来一字不差`, () => {
      const line = `MYSQL_PASSWORD=${formatEnvValue(value)}`;
      expect(parseEnvFile(line).MYSQL_PASSWORD).toBe(value);
    });

    it(`${label}：两个解析器结果一致`, () => {
      const line = `MYSQL_PASSWORD=${formatEnvValue(value)}`;
      expect(parseEnvContent(line).MYSQL_PASSWORD).toBe(parseEnvFile(line).MYSQL_PASSWORD);
    });
  }

  it('含 $ 的值必须用双引号 + \\$（单引号挡不住 dotenv-expand 的展开）', () => {
    // ⚠ 实测：K='pa$ss' → Next.js 的加载器读出来是 **pa**（$ss 被当成变量
    // 展开成空串）→ 「写 A 读成 B」→ 连不上库。
    // 双引号 + \$ 是唯一两边都认的写法（systemd 也认）。
    expect(formatEnvValue('pa$ss')).toBe('"pa\\$ss"');
    expect(parseEnvFile(`MYSQL_PASSWORD=${formatEnvValue('pa$ss')}`).MYSQL_PASSWORD).toBe('pa$ss');
  });

  it('无法无损表示的组合 → 直接报错（而不是写一个注定读不回的密码）', () => {
    // 含 $ 又含引号/反斜杠：双引号形式里 dotenv 不解 \" 与 \\（systemd 解）
    // → 两边读出的值必然不同 → 写出来也是错的。
    expect(() => formatEnvValue('pa$"ss')).toThrow();
    expect(() => formatEnvValue('pa$\\ss')).toThrow();
    // 含单引号又含双引号：单引号装不下，双引号里的 \" 又是上面那个问题。
    expect(() => formatEnvValue(`a'b"c`)).toThrow();
    // 含单引号又含反斜杠：同理。
    expect(() => formatEnvValue(`a'b\\c`)).toThrow();
  });

  it('只含引号或只含反斜杠（不含 $ / 换行 / 单引号）→ 单引号装得下，不报错', () => {
    // 单引号形式里 " 与 \ 都是字面量 → 三个解析器读出来一致 ✓
    expect(formatEnvValue('pa"ss')).toBe(`'pa"ss'`);
    expect(formatEnvValue('pa\\ss')).toBe(`'pa\\ss'`);
    expect(parseEnvFile(`MYSQL_PASSWORD=${formatEnvValue('pa"ss')}`).MYSQL_PASSWORD).toBe('pa"ss');
    expect(parseEnvFile(`MYSQL_PASSWORD=${formatEnvValue('pa\\ss')}`).MYSQL_PASSWORD).toBe('pa\\ss');
  });

  it('写出来的形式：默认单引号（三个解析器都按字面量读）', () => {
    expect(formatEnvValue('abc')).toBe("'abc'");
    expect(formatEnvValue('my #pass')).toBe("'my #pass'");
    expect(formatEnvValue('a"b')).toBe("'a\"b'");
    expect(formatEnvValue('a\\b')).toBe("'a\\b'");
    // 含换行/单引号 → 退回双引号 + 转义
    expect(formatEnvValue('a\nb')).toBe('"a\\nb"');
    expect(formatEnvValue(`a'b`)).toBe(`"a'b"`);
  });

  it('单引号里的 # 不是行尾注释', () => {
    expect(parseEnvFile("MYSQL_PASSWORD='my #pass'").MYSQL_PASSWORD).toBe('my #pass');
  });

  it('双引号里只解 \\n 与 \\r（与 dotenv 16.x 一致）', () => {
    expect(parseEnvFile('MYSQL_PASSWORD="a\\nb"').MYSQL_PASSWORD).toBe('a\nb');
    expect(parseEnvFile('MYSQL_PASSWORD="a\\rb"').MYSQL_PASSWORD).toBe('a\rb');
    // dotenv 不解 \" 与 \\ → 保持原样（本模块必须与它一致）
    expect(parseEnvFile('MYSQL_PASSWORD="a\\"b"').MYSQL_PASSWORD).toBe('a\\"b');
  });

  it('单引号里的内容是字面量（不解析转义）', () => {
    expect(parseEnvFile("MYSQL_PASSWORD='a\\nb'").MYSQL_PASSWORD).toBe('a\\nb');
  });

  it('兼容旧格式：没加引号的裸值照样能读（老配置不受影响）', () => {
    const parsed = parseEnvFile([
      'MYSQL_HOST=localhost',
      'MYSQL_PORT=3306',
      '# 注释行',
      'export MYSQL_USER=lottery',
      'MYSQL_DATABASE=lottery   # 行尾注释',
    ].join('\n'));
    expect(parsed.MYSQL_HOST).toBe('localhost');
    expect(parsed.MYSQL_PORT).toBe('3306');
    expect(parsed.MYSQL_USER).toBe('lottery');
    expect(parsed.MYSQL_DATABASE).toBe('lottery');
  });

  it('键名规则与 dotenv 一致：非法键名整行跳过', () => {
    // dotenv 的键名是 [\w.-]+（纯 ASCII）。两边规则不同的话，
    // 「Next 看到的键」与「应用自己看到的键」就会不一致。
    const parsed = parseEnvFile([
      '=novalue',
      'BAD KEY=1',
      '好=2',
      'OK=3',
    ].join('\n'));
    expect(parsed).toEqual({ OK: '3' });
  });

  it('写回时：冒号分隔的键也要被替换（dotenv 支持这种写法）', () => {
    // 早先只认 `=` → 旧行留着、新的追加在后面 → 文件里两个同名键。
    const dir = mkdtempSync(join(tmpdir(), 'env-write-'));
    try {
      const path = join(dir, '.env');
      writeFileSync(path, 'MYSQL_HOST: db.local\nMYSQL_PORT: 3306\nOTHER=keep\n', 'utf8');
      const saved = process.env.LOTTERY_ENV_FILE;
      process.env.LOTTERY_ENV_FILE = path;
      try {
        updateEnvFile({ MYSQL_HOST: 'new-host', MYSQL_PORT: '3307' });
        const content = readFileSync(path, 'utf8');
        // 每个键只出现一次（没有重复键）
        expect(content.split(/\r?\n/).filter((l) => l.startsWith('MYSQL_HOST'))).toHaveLength(1);
        const parsed = parseEnvFile(content);
        expect(parsed.MYSQL_HOST).toBe('new-host');
        expect(parsed.MYSQL_PORT).toBe('3307');
        expect(parsed.OTHER).toBe('keep');
      } finally {
        if (saved === undefined) delete process.env.LOTTERY_ENV_FILE;
        else process.env.LOTTERY_ENV_FILE = saved;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('写回时：跨行的值原样保留，不被截断成孤儿行', () => {
    // 按行重建会把跨行值截断成第一行 → 后面几行变成孤儿行 → 配置被写坏。
    // 宁可不改这个键（打警告），也不要写坏。
    const dir = mkdtempSync(join(tmpdir(), 'env-write-'));
    try {
      const path = join(dir, '.env');
      writeFileSync(path, 'CERT="line1\nline2"\nMYSQL_HOST=old\n', 'utf8');
      const saved = process.env.LOTTERY_ENV_FILE;
      process.env.LOTTERY_ENV_FILE = path;
      try {
        updateEnvFile({ MYSQL_HOST: 'new-host' });
        const parsed = parseEnvFile(readFileSync(path, 'utf8'));
        expect(parsed.CERT).toBe('line1\nline2'); // 完整
        expect(parsed.MYSQL_HOST).toBe('new-host'); // 别的键照常改
      } finally {
        if (saved === undefined) delete process.env.LOTTERY_ENV_FILE;
        else process.env.LOTTERY_ENV_FILE = saved;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('与 Next.js 自己的 dotenv 加载器一致', () => {
  // 这是最关键的一条断言：`next start` / `next dev` 用的就是 @next/env 的
  // 加载器（dotenv 16.3.1）。它与 systemd 对 \" \\ 的处理**相反** ——
  // 格式不对的话，会出现「应用自己读的是 A、Next 注入 process.env 的是 B」。
  it('Next.js 的加载器读出来的值与本模块完全一致', async () => {
    const values: Record<string, string> = {
      MYSQL_HOST: 'localhost',
      MYSQL_PASSWORD: 'p@ss with space',
      MYSQL_HASH: 'my #pass',
      MYSQL_QUOTE: 'quote"inside',
      MYSQL_BACKSLASH: 'back\\slash',
      MYSQL_NEWLINE: 'line1\nline2',
      MYSQL_TAB: 'tab\there',
      MYSQL_TRAILING: 'trailing ',
      // ⚠ 含 $ 的值：单引号挡不住 dotenv-expand 的展开（会被读成别的值）
      MYSQL_DOLLAR: 'pa$ss',
      MYSQL_DOLLAR_BRACE: 'pa${ss}word',
    };
    const dir = mkdtempSync(join(tmpdir(), 'envfmt-'));
    try {
      writeFileSync(
        join(dir, '.env'),
        `${Object.entries(values).map(([k, v]) => `${k}=${formatEnvValue(v)}`).join('\n')}\n`,
        'utf8',
      );
      const { loadEnvConfig } = await import('@next/env');
      for (const key of Object.keys(values)) delete process.env[key];
      // forceReload=true：loadEnvConfig 会缓存首次结果，不强制重载的话
      // 第二次调用会直接返回上一次的（换目录也没用）。
      loadEnvConfig(dir, false, console, true);
      for (const [key, expected] of Object.entries(values)) {
        expect(process.env[key], `Next.js 加载器读 ${key} 不一致`).toBe(expected);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
