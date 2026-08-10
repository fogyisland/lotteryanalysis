/**
 * 各数据源的金额格式互不相同，实测存在四种写法：
 *   福彩 ssq   "583235682"       纯整数元
 *   福彩 kl8   "87107772.70"     带小数元
 *   体彩 dlt   "817,996,545.38"  千分位 + 小数
 *   体彩 pl3   "46,937,518"      千分位无小数
 *
 * 一律归一化为「分」的整数存储。奖池可达 8 亿元（8e10 分），
 * 用 parseFloat(x) * 100 会引入浮点误差，故全程走字符串与 BigInt。
 */
export function parseAmountToCents(raw: string | null | undefined): number | null {
  if (raw == null) return null;

  const s = String(raw).replace(/[,\s]/g, '');
  if (s === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;

  const negative = s.startsWith('-');
  const body = negative ? s.slice(1) : s;
  const [intPart = '0', fracRaw = ''] = body.split('.');

  // 截断而非四舍五入：源数据最多两位小数，多出的位数不应影响分值
  const frac = (fracRaw + '00').slice(0, 2);
  const cents = BigInt(intPart) * 100n + BigInt(frac);

  return Number(negative ? -cents : cents);
}
