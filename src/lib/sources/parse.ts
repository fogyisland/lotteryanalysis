/**
 * 号码一律以字符串数组保存，不转数字——3D 开出 "7,0,8"、双色球开出 "02"，
 * 转成整数会丢掉前导零，而前导零是号码展示的一部分。
 *
 * 福彩用逗号分隔（"02,13,14"），体彩用空格分隔（"03 07 12"），
 * 用同一个正则吃掉两种，不必给调用方增加一个分隔符参数。
 */
export function parseNumbers(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/**
 * 中奖注数。体彩带千分位（"8,760,312"），福彩不带（"49448"）。
 *
 * 空字符串返回 null 而非 0：福彩用空串表示「该彩种没有这个奖级」
 * （双色球固定返回空的七等奖），而 "0" 表示「有这个奖级但本期零注」。
 * 两者混同会凭空造出不存在的奖级。
 */
export function parseCount(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  const s = String(raw).replace(/[,\s]/g, '');
  if (s === '') return null;
  if (!/^-?\d+$/.test(s)) return null;
  return Number(s);
}
