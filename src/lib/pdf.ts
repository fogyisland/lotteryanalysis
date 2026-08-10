import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem } from 'pdfjs-dist/types/src/display/api.js';

/**
 * 从 PDF 二进制中提取文字（按 pdfjs-dist 的 TextItem 顺序拼接）。
 *
 * 体彩公告 PDF 是文本型但版面有换行/缩进/空白行——直接 join('\n')
 * 后用正则匹配即可，不必依赖版面重建（pdftotext -layout 在不同
 * 二进制上的列对齐差异较大，反而不可靠）。
 */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  const pdf = await getDocument({ data, useSystemFonts: true, disableFontFace: true }).promise;
  const parts: string[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    parts.push(content.items.map((i) => ('str' in i ? i.str : '')).join('\n'));
  }
  return parts.join('\n');
}
