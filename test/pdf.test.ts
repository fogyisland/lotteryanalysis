import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractPdfText } from '../src/lib/pdf.js';
import { parsePl5Pdf, parseQxcPdf } from '../src/lib/sources/pdf.js';

async function loadText(pdfPath: string): Promise<string> {
  const buf = readFileSync(pdfPath);
  return extractPdfText(new Uint8Array(buf));
}

describe('extractPdfText', () => {
  it('pl5 fixture 取出可解析文本', async () => {
    const text = await loadText('test/fixtures/pl5-24115.pdf');
    expect(text).toContain('中国体育彩票排列5');
    expect(text).toContain('第24115期');
    expect(text).toContain('开奖日期');
    expect(text).toContain('6 2 0 2 3');
  });

  it('qxc fixture 取出可解析文本', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    expect(text).toContain('中国体育彩票7星彩');
    expect(text).toContain('第24101期');
    expect(text).toContain('6 2 5 0 3 3 + 6');
  });
});

describe('parsePl5Pdf', () => {
  it('解析期号、日期、销量、号码', async () => {
    const text = await loadText('test/fixtures/pl5-24115.pdf');
    const got = parsePl5Pdf(text, 'ref.pdf');

    expect(got.gameCode).toBe('pl5');
    expect(got.issue).toBe('24115');
    expect(got.drawDate).toBe('2024-05-04');
    expect(got.salesAmount).toBe(2049543000); // 20,495,430 元 → 分
    expect(got.numbersMain).toEqual(['6', '2', '0', '2', '3']);
    expect(got.numbersSpecial).toEqual([]);
    expect(got.winnerRegions).toEqual([]);
    expect(got.sourceRef).toBe('ref.pdf');
  });

  it('pl5 只有一个奖级（一等奖），金额固定为 10 万元', async () => {
    const text = await loadText('test/fixtures/pl5-24115.pdf');
    const got = parsePl5Pdf(text, 'ref.pdf');

    expect(got.prizeTiers).toHaveLength(1);
    expect(got.prizeTiers[0]).toMatchObject({
      tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 50,
    });
    expect(got.prizeTiers[0]!.prizePerBet).toBe(10000000); // 100,000 元 → 10,000,000 分
    expect(got.prizeTiers[0]!.totalPrize).toBe(500000000); // 5,000,000 元 → 500,000,000 分
  });

  it('解析奖池余额', async () => {
    const text = await loadText('test/fixtures/pl5-24115.pdf');
    const got = parsePl5Pdf(text, 'ref.pdf');
    expect(got.poolAmount).toBe(2073607014); // 20,736,070.14 元 → 分
  });
});

describe('parseQxcPdf', () => {
  it('七星彩 7 主 1 特号码切分正确', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    const got = parseQxcPdf(text, 'ref.pdf');

    expect(got.gameCode).toBe('qxc');
    expect(got.issue).toBe('24101');
    expect(got.drawDate).toBe('2024-09-01');
    expect(got.salesAmount).toBe(1601650600); // 16,016,506 元 → 分
    expect(got.numbersMain).toEqual(['6', '2', '5', '0', '3', '3']);
    expect(got.numbersSpecial).toEqual(['6']);
  });

  it('6 个奖级（一至六等奖）按 PDF 中出现顺序排列', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    const got = parseQxcPdf(text, 'ref.pdf');

    expect(got.prizeTiers.map((t) => t.tierKey)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(got.prizeTiers.map((t) => t.tierLabel)).toEqual([
      '一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖',
    ]);
  });

  it('一等奖 0 注时 prizePerBet 留空，totalPrize 解析为 0', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    const got = parseQxcPdf(text, 'ref.pdf');

    const first = got.prizeTiers[0]!;
    expect(first.winnerCount).toBe(0);
    expect(first.prizePerBet).toBeNull();
    expect(first.totalPrize).toBe(0);
  });

  it('正常奖级金额解析为分', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    const got = parseQxcPdf(text, 'ref.pdf');

    const tier2 = got.prizeTiers[1]!;
    expect(tier2.winnerCount).toBe(13);
    expect(tier2.prizePerBet).toBe(2161900); // 21,619 元 → 分
    expect(tier2.totalPrize).toBe(28104700); // 281,047 元 → 分

    const tier6 = got.prizeTiers[5]!;
    expect(tier6.winnerCount).toBe(743185);
    expect(tier6.prizePerBet).toBe(500); // 5 元
    expect(tier6.totalPrize).toBe(371592500); // 3,715,925 元
  });

  it('解析奖池余额', async () => {
    const text = await loadText('test/fixtures/qxc-24101.pdf');
    const got = parseQxcPdf(text, 'ref.pdf');
    expect(got.poolAmount).toBe(26139241364); // 261,392,413.64 元 → 分
  });
});
