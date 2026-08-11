// test/live.smoke.test.ts
import { describe, it, expect } from 'vitest';

const ENABLED = process.env.RUN_LIVE === '1';
const describeIfLive = ENABLED ? describe : describe.skip;

describeIfLive('live smoke', () => {
  it('cwl ssq 一页字段', async () => {
    const url =
      'https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice' +
      '?name=ssq&pageNo=1&pageSize=1&systemType=PC';
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.cwl.gov.cn/ygkj/wqkjgg/',
      },
    });
    expect(res.ok).toBe(true);
    const json = (await res.json()) as { result?: Array<Record<string, unknown>> };
    expect(json.result?.length).toBe(1);
    const rec = json.result![0]!;
    expect(rec).toHaveProperty('code');
    expect(rec).toHaveProperty('date');
    expect(rec).toHaveProperty('red');
    expect(rec).toHaveProperty('blue');
    expect(rec).toHaveProperty('prizegrades');
  });

  it('sporttery dlt 一页字段', async () => {
    const url =
      'https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry' +
      '?gameNo=85&provinceId=0&pageSize=1&isVerify=1&pageNo=1';
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://static.sporttery.cn/',
      },
    });
    expect(res.ok).toBe(true);
    const json = (await res.json()) as { value?: { list?: Array<Record<string, unknown>> } };
    expect(json.value?.list?.length).toBe(1);
    const rec = json.value!.list![0]!;
    expect(rec).toHaveProperty('lotteryDrawNum');
    expect(rec).toHaveProperty('lotteryDrawResult');
    expect(rec).toHaveProperty('prizeLevelList');
  });
});