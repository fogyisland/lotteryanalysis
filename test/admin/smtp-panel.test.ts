// test/admin/smtp-panel.test.ts
//
// SMTP 面板的两条「不能回显」约束（SSR 层面钉死）：
//
//   1. 密码框永远从空开始 —— 服务端只下发 `hasPassword: boolean`，
//      `defaults.pass` 必须是空串。这条一旦破防，页面上每个访客都能从
//      DOM 的 value 里读到 SMTP 明文密码（`type=password` 只是视觉遮挡）。
//   2. 「留空 = 不修改」必须是**可见文字**。占位符不算：placeholder 一输入
//      就消失，而这句提示恰恰是「什么都别输入」时才有意义的那句话。
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { SmtpConfig } from '../../src/lib/settings';

vi.mock('../../app/admin/(authed)/settings/actions', () => ({
  saveSmtpConfigAction: vi.fn(async () => ({ ok: true })),
  sendSmtpTestAction: vi.fn(async () => ({ ok: true })),
}));

const baseConfig: SmtpConfig = {
  enabled: true,
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  user: 'noreply@example.com',
  pass: '',
  from: 'noreply@example.com',
  to: ['ops@example.com'],
  events: ['test'],
  allowSelfSigned: false,
};

async function renderSmtp(hasPassword: boolean): Promise<string> {
  const { SmtpConfigPanel } = await import('../../app/admin/(authed)/settings/SmtpConfigPanel');
  return renderToString(createElement(SmtpConfigPanel, { defaults: baseConfig, hasPassword }));
}

describe('<SmtpConfigPanel /> 密码处理', () => {
  it('已存密码时：密码框为空 + 显示「留空则不修改」', async () => {
    const out = await renderSmtp(true);
    expect(out).toMatch(/type="password"/);
    // SSR 下受控 input 的 value 序列化在属性里，必须为空串。
    expect(out).toMatch(/type="password"[^>]*value=""/);
    expect(out).toContain('留空则不修改');
    // 明文绝不能出现在 HTML 里（这里 pass 本来就是空串，防的是将来有人
    // 改成「把已存密码塞进 defaults」）。
    expect(out).not.toContain('P@ssw0rd');
  });

  it('没存过密码时不给「留空则不修改」（会让人以为已经配好了）', async () => {
    const out = await renderSmtp(false);
    expect(out).not.toContain('留空则不修改');
    expect(out).toContain('邮箱密码或授权码');
  });

  it('自签名证书是个复选框（内网自建邮件服务器才需要）', async () => {
    const out = await renderSmtp(true);
    expect(out).toContain('允许自签名证书');
    expect(out).toMatch(/type="checkbox"/);
  });
});
