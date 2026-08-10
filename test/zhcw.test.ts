import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { stripJsonp } from '../src/lib/http.js';
import { parseZhcwRecord } from '../src/lib/sources/zhcw.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8'));

/** fixture 文件里保存的是已经剥掉 JSONP 包装后的 JSON 对象 */
const zhcwFixture = (name: string) => {
  const raw = readFileSync(`test/fixtures/${name}.json`, 'utf8');
  return JSON.parse(stripJsonp(raw));
};

describe('stripJsonp', () => {
  it('剥掉 cb({...}) 包装', () => {
    expect(stripJsonp('cb({"a":1})')).toBe('{"a":1}');
  });

  it('支持其他回调名', () => {
    expect(stripJsonp('jQuery1830_xyz({"a":2})')).toBe('{"a":2}');
  });

  it('没有包装时不改动', () => {
    expect(stripJsonp('{"a":3}')).toBe('{"a":3}');
  });

  it('空白容忍', () => {
    expect(stripJsonp('  cb ( {"a":4} )  ')).toBe('{"a":4}');
  });
});

describe('parseZhcwRecord — 双色球', () => {
  const rec = zhcwFixture('zhcw-1').data[0];
  const got = parseZhcwRecord('ssq', rec, 'ref.json');

  it('空格分隔的主号码拆为字符串数组，保留前导零的语义', () => {
    expect(got.numbersMain).toEqual(['02', '13', '14', '16', '20', '24']);
    expect(got.numbersSpecial).toEqual(['05']);
  });

  it('销量归一化为分', () => {
    expect(got.salesAmount).toBe(36736227400);
  });

  it('整数元奖池归一化为分', () => {
    expect(got.poolAmount).toBe(58323568200);
  });

  it('数字奖级 key 与 remark 作为可读 label', () => {
    expect(got.prizeTiers[0]).toMatchObject({
      tierKey: '1', tierLabel: '一等奖', winnerCount: 4, prizePerBet: 1000000000,
    });
  });

  it('zhcw 不提供中奖地区', () => {
    expect(got.winnerRegions).toEqual([]);
  });
});

describe('parseZhcwRecord — 2003 年的最早一期', () => {
  const recs = zhcwFixture('zhcw-1-early').data;
  const oldest = recs[recs.length - 1];
  const got = parseZhcwRecord('ssq', oldest, 'ref.json');

  it('期号、开奖日期与号码正确', () => {
    expect(got.issue).toBe('2003001');
    expect(got.drawDate).toBe('2003-02-23');
    expect(got.numbersMain).toEqual(['10', '11', '12', '13', '26', '28']);
    expect(got.numbersSpecial).toEqual(['11']);
  });

  it('2003 年的奖池为 0 是有效值，不是缺失', () => {
    expect(got.poolAmount).toBe(0);
  });

  it('全零奖级全部保留（六个奖级都在）', () => {
    expect(got.prizeTiers).toHaveLength(6);
    expect(got.prizeTiers.every((t) => t.winnerCount === 0 && t.prizePerBet === 0)).toBe(true);
  });
});

describe('parseZhcwRecord — 3D', () => {
  const rec = zhcwFixture('zhcw-2').data[0];
  const got = parseZhcwRecord('3d', rec, 'ref.json');

  it('3D 三个号码全部计入主号码，无特别号', () => {
    expect(got.numbersMain).toEqual(['7', '0', '8']);
    expect(got.numbersSpecial).toEqual([]);
  });

  it('与 cwl 行为一致：3D 在 zhcw 也不提供奖级与奖池', () => {
    // 官方 3D 公告页就没有奖级明细，两个源一致留空即可
    expect(got.prizeTiers).toEqual([]);
    expect(got.poolAmount).toBeNull();
  });
});

describe('parseZhcwRecord — 七乐彩', () => {
  const rec = zhcwFixture('zhcw-3').data[0];
  const got = parseZhcwRecord('qlc', rec, 'ref.json');

  it('七乐彩是 7 主 1 特，与 cwl 一致', () => {
    expect(got.numbersMain).toEqual(['02', '04', '06', '07', '08', '17', '19']);
    expect(got.numbersSpecial).toEqual(['25']);
  });

  it('整数元奖池归一化为分', () => {
    expect(got.poolAmount).toBe(65987900);
  });
});

describe('zhcw 翻页终止条件', () => {
  // 模拟 zhcw 的 bug：超过末页的请求会返回末页而不是空数组。
  // 我们的解析器必须借助「响应里的 pageNum」与「请求的 pageNum」比对来识别终止。

  it('当响应 pageNum 小于请求 pageNum 时停止迭代', async () => {
    const { isZhcwLastPage } = await import('../src/lib/sources/zhcw.js');

    expect(isZhcwLastPage({ requestedPage: 5, response: { pageNum: '5' } })).toBe(false);
    expect(isZhcwLastPage({ requestedPage: 5, response: { pageNum: '4' } })).toBe(true);
    // 末页本身不算终止（这是末页正常返回）
    expect(isZhcwLastPage({ requestedPage: 12, response: { pageNum: '12' } })).toBe(false);
    // 超过末页的请求返回末页 → 必须终止
    expect(isZhcwLastPage({ requestedPage: 13, response: { pageNum: '12' } })).toBe(true);
    // 响应里没有 pageNum 时无法判断，默认继续（与 data.length === 0 配合使用）
    expect(isZhcwLastPage({ requestedPage: 5, response: {} })).toBe(false);
  });
});
