import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { getSmtpConfig, writeSetting } from '../../src/lib/settings';
import { sendEmail } from '../../src/lib/notify/email';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('getSmtpConfig 默认与解析容错', () => {
  it('空表 → 默认关闭、587、无收件人', async () => {
    const cfg = await getSmtpConfig(getTestPool());
    expect(cfg.enabled).toBe(false);
    expect(cfg.port).toBe(587);
    expect(cfg.to).toEqual([]);
  });

  it('坏 JSON → 回退默认', async () => {
    const pool = getTestPool();
    await pool.query('INSERT INTO settings(`key`, value) VALUES(?, ?)', ['smtp', 'not-json']);
    expect((await getSmtpConfig(pool)).enabled).toBe(false);
  });

  it('非法端口 → 回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'smtp', {
      enabled: true, host: 'smtp.x.com', port: 99999, secure: false,
      user: 'u', pass: 'p', from: 'a@b.c', to: [], events: [],
    });
    expect((await getSmtpConfig(pool)).enabled).toBe(false);
  });

  it('未知事件 → 回退默认', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'smtp', {
      enabled: true, host: 'smtp.x.com', port: 587, secure: false,
      user: 'u', pass: 'p', from: 'a@b.c', to: [], events: ['nope'],
    });
    expect((await getSmtpConfig(pool)).enabled).toBe(false);
  });

  it('合法配置 → 原样读回', async () => {
    const pool = getTestPool();
    const cfg = {
      enabled: true, host: 'smtp.x.com', port: 465, secure: true,
      user: 'u', pass: 'p', from: 'a@b.c', to: ['x@y.com'], events: ['test'],
    };
    await writeSetting(pool, 'smtp', cfg);
    expect(await getSmtpConfig(pool)).toEqual(cfg);
  });
});

describe('sendEmail 边界', () => {
  it('未启用 → ok:false not_configured，不抛', async () => {
    const cfg = {
      enabled: false, host: '', port: 587, secure: false,
      user: '', pass: '', from: '', to: [], events: [],
    };
    expect(await sendEmail(cfg, 't', 'c')).toEqual({ ok: false, error: 'not_configured' });
  });

  it('无收件人 → ok:false not_configured', async () => {
    const cfg = {
      enabled: true, host: 'smtp.x.com', port: 587, secure: false,
      user: 'u', pass: 'p', from: 'a@b.c', to: [], events: [],
    };
    expect(await sendEmail(cfg, 't', 'c')).toEqual({ ok: false, error: 'not_configured' });
  });
});
