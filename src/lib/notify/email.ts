// 邮件通知通道（SMTP）。
// 使用 nodemailer，配置来自 settings 表的 smtp 键。
// 契约与其他通知通道一致：不抛异常，失败以 { ok: false, error } 返回。

import nodemailer from 'nodemailer';
import type { SmtpConfig } from '../settings';
import { renderNotifyMessage } from './message';
import type { AlertPayload } from './types';

export interface EmailSendResult {
  ok: boolean;
  error?: string;
}

function markdownToText(markdown: string): string {
  return markdown
    .replace(/^###\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*]\s+/gm, '· ')
    .trim();
}

function buildTransport(cfg: SmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user
      ? { user: cfg.user, pass: cfg.pass }
      : undefined,
    // 自签名证书的内网邮件服务器常用 —— 但**必须是显式选项**（默认校验证书）。
    // 早先硬编码 rejectUnauthorized: false：任何能插入网络路径的人都能拿到
    // SMTP AUTH 凭据（授权码通常就是邮箱密码），并把告警邮件读走。
    tls: cfg.allowSelfSigned ? { rejectUnauthorized: false } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
  });
}

export async function sendEmail(
  cfg: SmtpConfig,
  subject: string,
  content: string,
): Promise<EmailSendResult> {
  if (!cfg.enabled || !cfg.host || cfg.to.length === 0) {
    return { ok: false, error: 'not_configured' };
  }
  try {
    const text = markdownToText(content);
    const info = await buildTransport(cfg).sendMail({
      from: cfg.from || cfg.user,
      to: cfg.to.join(', '),
      subject: `【洛书数洛】${subject}`,
      text,
      html: `<div style="font-family:system-ui,sans-serif;line-height:1.7;color:#1d1d22;max-width:640px">
        <h2>${escapeHtml(subject)}</h2>
        <pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(text)}</pre>
        <hr style="border:none;border-top:1px solid #ddd;margin-top:24px"/>
        <p style="color:#888;font-size:12px">洛书数洛 · 自动通知，请勿直接回复</p>
      </div>`,
    });
    return { ok: true, ...(info.messageId ? {} : {}) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** 把一个 AlertPayload 渲染后发邮件。 */
export async function sendAlertEmail(
  cfg: SmtpConfig,
  payload: AlertPayload,
): Promise<EmailSendResult> {
  const { title, content } = renderNotifyMessage(payload);
  return sendEmail(cfg, title, content);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!
  ));
}
