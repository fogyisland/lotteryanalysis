const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const DEFAULT_DELAY_MS = 300;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpError extends Error {}

/**
 * 带重试的 JSON 抓取。
 *
 * 两个源都会在被限流时返回 HTML 错误页而非 JSON（实测福彩在缺少 Referer 时
 * 直接返回空响应），因此「响应不是合法 JSON」与网络错误同等对待、一并重试。
 */
export async function fetchJson(
  url: string,
  referer: string,
  attempts = 3,
): Promise<unknown> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Referer: referer,
          Accept: 'application/json, text/javascript, */*; q=0.01',
        },
      });

      if (!res.ok) throw new HttpError(`HTTP ${res.status}`);

      const text = await res.text();
      if (text.trim() === '') throw new HttpError('空响应');

      try {
        return JSON.parse(text);
      } catch {
        throw new HttpError(`响应不是合法 JSON（前120字符：${text.slice(0, 120)}）`);
      }
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await sleep(DEFAULT_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new HttpError(`抓取失败 ${url}：${(lastError as Error)?.message ?? lastError}`);
}
