import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseCwlRecord } from '../src/lib/sources/cwl.js';
import { parseSportteryRecord } from '../src/lib/sources/sporttery.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8'));

describe('parseCwlRecord — 双色球', () => {
  const rec = fixture('cwl-ssq').result[0];
  const got = parseCwlRecord('ssq', rec, 'ref.json');

  it('拆出红球与蓝球', () => {
    expect(got.numbersMain).toEqual(['02', '13', '14', '16', '20', '24']);
    expect(got.numbersSpecial).toEqual(['05']);
  });

  it('从带星期的日期中取出 ISO 日期', () => {
    expect(got.drawDate).toBe('2026-08-09');
  });

  it('金额归一化为分', () => {
    expect(got.salesAmount).toBe(36736227400);
    expect(got.poolAmount).toBe(58323568200);
  });

  it('跳过双色球并不存在的七等奖（typenum 为空串）', () => {
    expect(got.prizeTiers.map((t) => t.tierKey)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(got.prizeTiers).toHaveLength(6);
  });

  it('数字奖级译为可读名称', () => {
    expect(got.prizeTiers[0]!.tierLabel).toBe('一等奖');
    expect(got.prizeTiers[0]!.winnerCount).toBe(4);
    expect(got.prizeTiers[0]!.prizePerBet).toBe(1000000000);
  });

  it('解析一等奖中奖地区', () => {
    expect(got.winnerRegions).toEqual([
      { region: '湖南', betCount: 1 },
      { region: '广东', betCount: 1 },
      { region: '新疆', betCount: 1 },
      { region: '深圳', betCount: 1 },
    ]);
  });
});

describe('parseCwlRecord — 七乐彩', () => {
  const list = fixture('cwl-qlc').result;

  it('零注中奖的一等奖必须写入且为 0，不能与“不存在”混同', () => {
    const got = parseCwlRecord('qlc', list[0], 'ref.json');
    expect(got.prizeTiers).toHaveLength(7);
    expect(got.prizeTiers[0]).toMatchObject({
      tierKey: '1', tierLabel: '一等奖', winnerCount: 0, prizePerBet: 0,
    });
  });

  it('content 为“共0注”时无中奖地区', () => {
    expect(parseCwlRecord('qlc', list[0], 'ref.json').winnerRegions).toEqual([]);
  });

  it('正常期次解析出地区', () => {
    expect(parseCwlRecord('qlc', list[1], 'ref.json').winnerRegions).toEqual([
      { region: '江苏', betCount: 1 },
      { region: '浙江', betCount: 1 },
      { region: '山东', betCount: 1 },
    ]);
  });
});

describe('parseCwlRecord — 3D', () => {
  const got = parseCwlRecord('3d', fixture('cwl-3d').result[0], 'ref.json');

  it('保留单数字号码的原始形态', () => {
    expect(got.numbersMain).toEqual(['7', '0', '8']);
    expect(got.numbersSpecial).toEqual([]);
  });

  it('销量可用', () => {
    expect(got.salesAmount).toBe(10624128800);
  });

  it('该接口不提供 3D 的奖级与奖池，一律留空而非填 0', () => {
    expect(got.prizeTiers).toEqual([]);
    expect(got.poolAmount).toBeNull();
  });
});

describe('parseCwlRecord — 快乐8', () => {
  const got = parseCwlRecord('kl8', fixture('cwl-kl8').result[0], 'ref.json');

  it('解析 20 个号码', () => {
    expect(got.numbersMain).toHaveLength(20);
    expect(got.numbersSpecial).toEqual([]);
  });

  it('带小数的奖池归一化为分', () => {
    expect(got.poolAmount).toBe(8710777270);
  });

  it('字符串奖级保留原始 key 并译出可读名称', () => {
    expect(got.prizeTiers).toHaveLength(39);
    expect(got.prizeTiers[0]).toMatchObject({
      tierKey: 'x10z10', tierLabel: '选10中10', tierOrder: 0, winnerCount: 1,
    });
  });
});

describe('parseSportteryRecord — 大乐透', () => {
  const got = parseSportteryRecord('dlt', 5, fixture('sporttery-85').value.list[0], 'ref.json');

  it('按前区5后区2拆分开奖号码', () => {
    expect(got.numbersMain).toEqual(['03', '07', '12', '14', '26']);
    expect(got.numbersSpecial).toEqual(['05', '11']);
  });

  it('千分位金额归一化为分', () => {
    expect(got.salesAmount).toBe(32645812500);
    expect(got.poolAmount).toBe(81799654538);
  });

  it('追加奖级与常规奖级并存且互不覆盖', () => {
    const keys = got.prizeTiers.map((t) => t.tierKey);
    expect(keys).toContain('一等奖');
    expect(keys).toContain('一等奖(追加)');
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('中奖注数去千分位', () => {
    const t = got.prizeTiers.find((x) => x.tierKey === '七等奖')!;
    expect(t.winnerCount).toBe(8760312);
    expect(t.prizePerBet).toBe(500);
  });

  it('体彩不提供中奖地区', () => {
    expect(got.winnerRegions).toEqual([]);
  });
});

describe('parseSportteryRecord — 排列3', () => {
  const got = parseSportteryRecord('pl3', 3, fixture('sporttery-35').value.list[0], 'ref.json');

  it('三个号码全部计入主号码', () => {
    expect(got.numbersMain).toEqual(['5', '1', '5']);
    expect(got.numbersSpecial).toEqual([]);
  });

  it('玩法名作为奖级 key', () => {
    expect(got.prizeTiers.map((t) => t.tierKey)).toEqual(['直选', '组选3', '组选6']);
  });

  it('零注中奖的玩法写入为 0', () => {
    const t = got.prizeTiers.find((x) => x.tierKey === '组选6')!;
    expect(t.winnerCount).toBe(0);
    expect(t.prizePerBet).toBe(17300);
  });

  it('奖池为 0 是有效值', () => {
    expect(got.poolAmount).toBe(0);
  });
});

describe('parseSportteryRecord — 排列5', () => {
  const got = parseSportteryRecord('pl5', 5, fixture('sporttery-pl5').value.list[0], 'ref.json');

  it('5 个号码全部计入主号码，无特别号', () => {
    expect(got.numbersMain).toEqual(['5', '1', '5', '4', '3']);
    expect(got.numbersSpecial).toEqual([]);
  });

  it('单注奖金 100,000 元归一化为分', () => {
    expect(got.salesAmount).toBe(2178878200);
    expect(got.prizeTiers[0]).toMatchObject({
      tierKey: '一等奖', tierLabel: '一等奖', winnerCount: 256, prizePerBet: 10000000,
    });
  });
});

describe('parseSportteryRecord — 七星彩', () => {
  const got = parseSportteryRecord('qxc', 6, fixture('sporttery-qxc').value.list[0], 'ref.json');

  it('七星彩前 6 位主号，最后 1 位特别号（与 PDF 一致）', () => {
    expect(got.numbersMain).toEqual(['7', '9', '5', '8', '5', '0']);
    expect(got.numbersSpecial).toEqual(['6']);
  });

  it('一等奖 0 注时 prizePerBet 留空', () => {
    const tier1 = got.prizeTiers.find((t) => t.tierKey === '一等奖')!;
    expect(tier1.winnerCount).toBe(0);
    expect(tier1.prizePerBet).toBeNull();
  });

  it('其他奖级正常解析', () => {
    expect(got.prizeTiers.map((t) => t.tierKey)).toEqual([
      '一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖',
    ]);
  });
});
