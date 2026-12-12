import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// renameSync 的失败与否要能在用例里切换 —— 用 vi.hoisted 把状态提到
// mock 工厂之外（工厂在 import 阶段就执行，普通 const 会踩 TDZ）。
const state = vi.hoisted(() => ({ renameShouldFail: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    default: actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (state.renameShouldFail) {
        const error = new Error('EROFS: read-only file system, rename') as NodeJS.ErrnoException;
        error.code = 'EROFS';
        throw error;
      }
      return actual.renameSync(...args);
    },
  };
});

/**
 * 动态载入被测模块。
 *
 * 必须用 resetModules + 动态 import：setupFiles（test/setup.ts）会先加载
 * src/lib/db/config.js → setup-config.ts，模块进了缓存 —— 此时再注册 fs 的
 * mock 对它无效（缓存里的模块还握着真实的 renameSync）。
 */
async function loadModule() {
  vi.resetModules();
  return await import('../../src/lib/db/setup-config');
}

let tmpDir: string;
let envPath: string;

beforeEach(() => {
  state.renameShouldFail = false;
  tmpDir = mkdtempSync(join(tmpdir(), 'lottery-envwrite-'));
  envPath = join(tmpDir, '.env');
  process.env.LOTTERY_ENV_FILE = envPath;
});

afterEach(() => {
  delete process.env.LOTTERY_ENV_FILE;
  delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG;
  rmSync(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('.env 落盘方式', () => {
  it('目录可写 → 原子替换（临时文件 + rename）', async () => {
    const { updateEnvFile, readEnvFile } = await loadModule();
    writeFileSync(envPath, 'A=1\n', 'utf8');

    const strategy = updateEnvFile({ B: '2' });

    expect(strategy).toBe('atomic');
    expect(readEnvFile()).toEqual({ A: '1', B: '2' });
    // 临时文件不应残留
    expect(existsSync(`${envPath}.tmp`)).toBe(false);
  });

  it('rename 失败（父目录只读）→ 退化为就地覆写，内容照样正确', async () => {
    const { updateEnvFile, readEnvFile } = await loadModule();
    writeFileSync(envPath, 'A=1\n', 'utf8');
    state.renameShouldFail = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const strategy = updateEnvFile({ B: '2' });

    expect(strategy).toBe('in-place');
    // 值一律加引号（默认单引号，见 formatEnvValue）：密码里有空格 / # / 引号时
    // 裸写会被读坏。读回来仍然要等于原值。
    expect(readFileSync(envPath, 'utf8')).toContain("B='2'");
    expect(readEnvFile()).toEqual({ A: '1', B: '2' });
    // 残留的临时文件要清掉
    expect(existsSync(`${envPath}.tmp`)).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it('两种方式都失败 → 抛错（不静默吞掉）', async () => {
    const { updateEnvFile } = await loadModule();
    // 目标是个目录：临时文件能建，rename 必失败，就地覆写也必失败。
    const dirTarget = join(tmpDir, 'env-as-dir');
    mkdirSync(dirTarget, { recursive: true });
    process.env.LOTTERY_ENV_FILE = dirTarget;
    state.renameShouldFail = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() => updateEnvFile({ A: '1' })).toThrow();
  });
});

describe('.env 路径解析', () => {
  it('LOTTERY_ENV_FILE 优先于当前工作目录', async () => {
    const { envFilePath } = await loadModule();
    expect(envFilePath()).toBe(envPath);
  });

  it('没设 LOTTERY_ENV_FILE → 用当前工作目录下的 .env', async () => {
    const { envFilePath } = await loadModule();
    delete process.env.LOTTERY_ENV_FILE;
    expect(envFilePath()).toBe(join(process.cwd(), '.env'));
  });

  it('standalone 产物里没设 LOTTERY_ENV_FILE → 警告（写对了地方也白搭）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    delete process.env.LOTTERY_ENV_FILE;
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = '{}';

    const mod = await loadModule();
    expect(mod.isStandaloneRuntime()).toBe(true);
    mod.envFilePath();

    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain('LOTTERY_ENV_FILE');
  });

  it('非 standalone → 不告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = await loadModule();
    expect(mod.isStandaloneRuntime()).toBe(false);
    mod.envFilePath();
    expect(warn).not.toHaveBeenCalled();
  });
});
