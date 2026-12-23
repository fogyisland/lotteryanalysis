import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnvContent, loadEnvFiles } from '../../src/lib/mcp/load-env';

describe('parseEnvContent', () => {
  it('解析 KEY=VALUE、跳过注释与空行', () => {
    const out = parseEnvContent('# 注释\n\nA=1\nB=two\n');
    expect(out).toEqual({ A: '1', B: 'two' });
  });

  it('剥离行内注释（非引号值）', () => {
    const out = parseEnvContent('MYSQL_PASSWORD=change-me  # 业务账号\n');
    expect(out.MYSQL_PASSWORD).toBe('change-me');
  });

  it('引号值保留 # 与空格', () => {
    const out = parseEnvContent(`A="has # hash  spaces"\nB='x # y'\n`);
    expect(out.A).toBe('has # hash  spaces');
    expect(out.B).toBe('x # y');
  });

  it('跳过非法行', () => {
    const out = parseEnvContent('=novalue\nBAD KEY=1\n好=2\nOK=3\n');
    expect(out).toEqual({ OK: '3' });
  });
});

describe('loadEnvFiles', () => {
  let tmp: string;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'load-env-'));
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  function remember(key: string): void {
    saved[key] = process.env[key];
    delete process.env[key];
  }

  it('.env.local 优先于 .env', () => {
    writeFileSync(join(tmp, '.env.local'), 'LT_TEST_A=local\n');
    writeFileSync(join(tmp, '.env'), 'LT_TEST_A=base\n');
    remember('LT_TEST_A');
    loadEnvFiles(tmp);
    expect(process.env.LT_TEST_A).toBe('local');
  });

  it('不覆盖已存在的变量', () => {
    writeFileSync(join(tmp, '.env.local'), 'LT_TEST_B=from-file\n');
    remember('LT_TEST_B');
    process.env.LT_TEST_B = 'already-set';
    loadEnvFiles(tmp);
    expect(process.env.LT_TEST_B).toBe('already-set');
  });

  it('文件缺失静默跳过', () => {
    expect(() => loadEnvFiles(tmp)).not.toThrow();
  });

  it('读 LOTTERY_ENV_FILE 指向的配置文件（生产环境配置只在那里）', () => {
    // 服务器上应用目录里没有 .env，配置在 /var/lib/lottery/lottery.env；
    // 手工跑 `npm run train:lstm` 时全靠这个变量拿到数据库连接。
    const envFile = join(tmp, 'lottery.env');
    writeFileSync(envFile, 'LT_TEST_C=from-env-file\n');
    remember('LT_TEST_C');
    remember('LOTTERY_ENV_FILE');
    process.env.LOTTERY_ENV_FILE = envFile;
    loadEnvFiles(tmp);
    expect(process.env.LT_TEST_C).toBe('from-env-file');
  });

  it('LOTTERY_ENV_FILE 优先于 .env.local（与 setup-config 的 envFilePath 一致）', () => {
    const envFile = join(tmp, 'lottery.env');
    writeFileSync(envFile, 'LT_TEST_D=from-env-file\n');
    writeFileSync(join(tmp, '.env.local'), 'LT_TEST_D=local\n');
    remember('LT_TEST_D');
    remember('LOTTERY_ENV_FILE');
    process.env.LOTTERY_ENV_FILE = envFile;
    loadEnvFiles(tmp);
    expect(process.env.LT_TEST_D).toBe('from-env-file');
  });
});
