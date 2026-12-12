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
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseEnvFile,
  formatEnvValue,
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

  it('写出来的形式：默认单引号（三个解析器都按字面量读）', () => {
    expect(formatEnvValue('abc')).toBe("'abc'");
    expect(formatEnvValue('my #pass')).toBe("'my #pass'");
    expect(formatEnvValue('a"b')).toBe("'a\"b'");
    expect(formatEnvValue('a\\b')).toBe("'a\\b'");
    // 含换行/单引号 → 退回双引号 + 转义
    expect(formatEnvValue('a\nb')).toBe('"a\\nb"');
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
      loadEnvConfig(dir, false);
      for (const [key, expected] of Object.entries(values)) {
        expect(process.env[key], `Next.js 加载器读 ${key} 不一致`).toBe(expected);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
