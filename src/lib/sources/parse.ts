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
