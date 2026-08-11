import { describe, it, expect } from 'vitest';
import { parseAmountToCents } from '../src/lib/money.js';
import { parseNumbers, parseCount } from '../src/lib/sources/parse.js';
import { parseWinnerRegions } from '../src/lib/sources/regions.js';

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
    // 0.1 元 + 0.2 元式的浮点陷阱，用字符串解析必须精确
    expect(parseAmountToCents('239797372.94')).toBe(23979737294);
  });
});

describe('parseNumbers', () => {
  it('拆分福彩逗号分隔的双色球红球', () => {
    expect(parseNumbers('02,13,14,16,20,24')).toEqual(['02', '13', '14', '16', '20', '24']);
  });

  it('保留前导零', () => {
    expect(parseNumbers('02,04')).toEqual(['02', '04']);
  });

  it('拆分3D的单数字', () => {
    expect(parseNumbers('7,0,8')).toEqual(['7', '0', '8']);
  });

  it('拆分体彩空格分隔的大乐透', () => {
    expect(parseNumbers('03 07 12 14 26 05 11')).toEqual(
      ['03', '07', '12', '14', '26', '05', '11'],
    );
  });

  it('拆分排列3的空格分隔单数字', () => {
    expect(parseNumbers('5 1 5')).toEqual(['5', '1', '5']);
  });

  it('拆分快乐8的20个号码', () => {
    const raw = '04,05,08,12,14,20,23,24,25,30,35,37,46,51,53,60,74,75,77,78';
    expect(parseNumbers(raw)).toHaveLength(20);
  });

  it('空值返回空数组', () => {
    expect(parseNumbers('')).toEqual([]);
    expect(parseNumbers(null)).toEqual([]);
    expect(parseNumbers(undefined)).toEqual([]);
  });

  it('混合分隔符（逗号 + 空格）', () => {
    expect(parseNumbers('01,02 03')).toEqual(['01', '02', '03']);
  });
});

describe('parseWinnerRegions', () => {
  it('解析多地区中奖并排除“共N注”汇总', () => {
    expect(parseWinnerRegions('湖南1注，广东1注，新疆1注，深圳1注，共4注。')).toEqual([
      { region: '湖南', betCount: 1 },
      { region: '广东', betCount: 1 },
      { region: '新疆', betCount: 1 },
      { region: '深圳', betCount: 1 },
    ]);
  });

  it('解析多位数注数', () => {
    const got = parseWinnerRegions('天津1注，河南13注，黑龙江3注，浙江3注，共20注。');
    expect(got).toEqual([
      { region: '天津', betCount: 1 },
      { region: '河南', betCount: 13 },
      { region: '黑龙江', betCount: 3 },
      { region: '浙江', betCount: 3 },
    ]);
  });

  it('解析三字地区名', () => {
    expect(parseWinnerRegions('北京1注，内蒙古2注，共3注。')).toEqual([
      { region: '北京', betCount: 1 },
      { region: '内蒙古', betCount: 2 },
    ]);
  });

  it('同一地区分多段出现时累加注数', () => {
    // 实测：官方会把同一省份的不同网点分开列出，直接建行会撞主键
    expect(parseWinnerRegions('天津1注，河南13注，黑龙江3注，河南1注，共18注。')).toEqual([
      { region: '天津', betCount: 1 },
      { region: '河南', betCount: 14 },
      { region: '黑龙江', betCount: 3 },
    ]);
  });

  it('零注开出返回空数组', () => {
    expect(parseWinnerRegions('共0注。')).toEqual([]);
  });

  it('单地区中奖', () => {
    expect(parseWinnerRegions('重庆1注。')).toEqual([{ region: '重庆', betCount: 1 }]);
  });

  it('空值返回空数组', () => {
    expect(parseWinnerRegions('')).toEqual([]);
    expect(parseWinnerRegions(null)).toEqual([]);
    expect(parseWinnerRegions(undefined)).toEqual([]);
  });

  it('无法识别的文案不抛错', () => {
    expect(parseWinnerRegions('详见开奖公告')).toEqual([]);
  });
});

describe('parseCount', () => {
  it('整数（福彩无千分位）', () => {
    expect(parseCount('49448')).toBe(49448);
  });

  it('千分位（体彩）', () => {
    expect(parseCount('8,760,312')).toBe(8760312);
  });

  it('空串 → null（不是 0）', () => {
    // 关键边界：空串代表「该彩种不存在此奖级」，0 代表「存在但零注」，
    // 两者混同会凭空造出双色球七等奖之类的脏数据。
    expect(parseCount('')).toBeNull();
  });

  it('"0" → 0（有效值，不是缺失）', () => {
    expect(parseCount('0')).toBe(0);
  });

  it('null → null', () => {
    expect(parseCount(null)).toBeNull();
  });

  it('number 输入直通', () => {
    expect(parseCount(42)).toBe(42);
  });
});
