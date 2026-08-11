import { describe, it, expect } from 'vitest';
import { parseAmountToCents } from '../src/lib/money.js';

describe('parseAmountToCents', () => {
  it('接受福彩的纯整数元', () => {
    expect(parseAmountToCents('583235682')).toBe(58323568200);
  });

  it('接受福彩快乐8的带小数元', () => {
    expect(parseAmountToCents('87107772.70')).toBe(8710777270);
  });

  it('接受体彩的千分位加小数', () => {
    expect(parseAmountToCents('817,996,545.38')).toBe(81799654538);
  });

  it('接受体彩的千分位无小数', () => {
    expect(parseAmountToCents('46,937,518')).toBe(4693751800);
  });

  it('零是有效值，不是缺失', () => {
    expect(parseAmountToCents('0')).toBe(0);
  });

  it('空字符串视为缺失', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents(null)).toBeNull();
    expect(parseAmountToCents(undefined)).toBeNull();
  });

  it('非数字视为缺失而非抛错', () => {
    expect(parseAmountToCents('--')).toBeNull();
  });

  it('一位小数补齐到分', () => {
    expect(parseAmountToCents('1.5')).toBe(150);
  });

  it('亿级金额不产生浮点误差', () => {
    // 0.1 + 0.2 式的浮点陷阱，用字符串解析必须精确
    expect(parseAmountToCents('239797372.94')).toBe(23979737294);
  });
});
