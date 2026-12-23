// 企业微信群机器人发送端。
//
// 文档：https://developer.work.weixin.qq.com/document/path/91770
// 消息体：{ msgtype: 'markdown', markdown: { content } }，content 上限 4096 字节。
// 响应体：{ errcode: 0, errmsg: 'ok' } —— HTTP 200 也可能业务失败，必须查 errcode。

import { fetchExternal, describeFetchError } from '../http';

export interface WecomSendResult {
  ok: boolean;
  error?: string;
}

/** 按字符粗略截断，留出标题与省略号余量（4096 字节 ≈ 1300+ 汉字）。 */
const MAX_CONTENT_CHARS = 1800;

export function formatWecomContent(title: string, content: string): string {
  const full = `### ${title}\n${content}`;
  return full.length > MAX_CONTENT_CHARS
    ? `${full.slice(0, MAX_CONTENT_CHARS)}\n…（内容过长已截断）`
    : full;
}

/**
 * 发送一条 markdown 消息到企业微信群机器人。
 * 不抛异常——失败以 { ok: false, error } 返回，由调用方决定是否记录。
 *
 * 走不走代理由「代理范围」里的「企业微信通知」决定（默认不走）。
 */
export async function sendWecom(
  webhookUrl: string,
  title: string,
  content: string,
): Promise<WecomSendResult> {
  try {
    const res = await fetchExternal(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { content: formatWecomContent(title, content) },
      }),
      signal: AbortSignal.timeout(5_000),
    }, 'wecom');
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    let body: { errcode?: number; errmsg?: string } = {};
    try {
      body = JSON.parse(res.text) as { errcode?: number; errmsg?: string };
    } catch {
      return { ok: false, error: 'bad_response' };
    }
    if (body.errcode !== 0) {
      return { ok: false, error: body.errmsg ?? `errcode_${body.errcode}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: describeFetchError(e) };
  }
}
