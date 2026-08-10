export interface WinnerRegion {
  region: string;
  betCount: number;
}

/**
 * 福彩 content 字段是一句中文，形如：
 *   "湖南1注，广东1注，新疆1注，深圳1注，共4注。"
 *   "重庆1注。"
 *   "共0注。"
 *
 * 这是官方唯一公开的地区维度数据——没有分省销量，也没有分省的各等奖明细。
 * 解析失败一律返回空数组而不抛错：地区数据是附加品，不应让它中断主数据入库。
 */
export function parseWinnerRegions(content: string | null | undefined): WinnerRegion[] {
  if (!content) return [];

  const cleaned = String(content).replace(/[。.\s]+$/, '');
  const out: WinnerRegion[] = [];

  for (const segment of cleaned.split(/[，,、]/)) {
    const s = segment.trim();
    if (s === '') continue;

    // "共4注" 是全国汇总，不是地区，计入会导致总数翻倍
    if (s.startsWith('共')) continue;

    const m = /^(.+?)(\d+)注$/.exec(s);
    if (!m) continue;

    out.push({ region: m[1]!, betCount: Number(m[2]) });
  }

  return out;
}
