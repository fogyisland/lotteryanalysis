import { fetchJson, sleep, DEFAULT_DELAY_MS } from '../http.js';
import { saveRaw, loadRaw, rawRef } from '../archive.js';
import { parseCwlRecord, type CwlRecord } from './cwl.js';
import { parseSportteryRecord, type SportteryRecord } from './sporttery.js';
import type { FetchOptions, LotterySource, NormalizedDraw } from './types.js';

const CWL_REFERER = 'https://www.cwl.gov.cn/ygkj/wqkjgg/';
const CWL_PAGE_SIZE = 1000; // 实测该接口接受 1000 条/页

const SPORTTERY_REFERER = 'https://static.sporttery.cn/';
const SPORTTERY_PAGE_SIZE = 100; // 实测硬上限 100 条/页

/**
 * 翻页一律以「本页返回 0 条」为终止条件，不使用接口返回的 total。
 * 实测七乐彩的 total 与双色球完全相同（均为 2049），该字段不可信。
 */
function cwlSource(code: string, name: string, apiName: string): LotterySource {
  return {
    code,
    name,
    source: 'cwl',
    async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page);
          if (json === null) return;
        } else {
          const url =
            `https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice` +
            `?name=${apiName}&pageNo=${page}&pageSize=${CWL_PAGE_SIZE}&systemType=PC`;
          json = await fetchJson(url, CWL_REFERER);
        }

        const result = (json as { result?: CwlRecord[] })?.result ?? [];
        if (result.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json);
        const ref = rawRef(code, page);

        for (const rec of result) yield parseCwlRecord(code, rec, ref);

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

function sportterySource(
  code: string,
  name: string,
  gameNo: string,
  mainCount: number,
): LotterySource {
  return {
    code,
    name,
    source: 'sporttery',
    async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page);
          if (json === null) return;
        } else {
          const url =
            `https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry` +
            `?gameNo=${gameNo}&provinceId=0&pageSize=${SPORTTERY_PAGE_SIZE}&isVerify=1&pageNo=${page}`;
          json = await fetchJson(url, SPORTTERY_REFERER);
        }

        const list = (json as { value?: { list?: SportteryRecord[] } })?.value?.list ?? [];
        if (list.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json);
        const ref = rawRef(code, page);

        for (const rec of list) yield parseSportteryRecord(code, mainCount, rec, ref);

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

/** 第一阶段：6 个有官方 API 的彩种。排列5 与七星彩需解析公告 PDF，属第二阶段 */
export const SOURCES: LotterySource[] = [
  cwlSource('ssq', '双色球', 'ssq'),
  cwlSource('3d', '福彩3D', '3d'),
  cwlSource('qlc', '七乐彩', 'qlc'),
  cwlSource('kl8', '快乐8', 'kl8'),
  sportterySource('dlt', '超级大乐透', '85', 5),
  sportterySource('pl3', '排列3', '35', 3),
];
