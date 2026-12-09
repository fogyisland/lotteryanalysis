import { fetchJson, fetchJsonp, sleep, DEFAULT_DELAY_MS } from '../http';
import { saveRaw, loadRaw, rawRef } from '../archive';
import { parseCwlRecord, type CwlRecord } from './cwl';
import { parseSportteryRecord, type SportteryRecord } from './sporttery';
import { parseZhcwRecord, isZhcwLastPage, type ZhcwRecord } from './zhcw';
import type { FetchOptions, LotterySource, NormalizedDraw } from './types';

const CWL_REFERER = 'https://www.cwl.gov.cn/ygkj/wqkjgg/';
const CWL_PAGE_SIZE = 1000; // 实测该接口接受 1000 条/页

const ZHCW_REFERER = 'https://www.zhcw.com/';
const ZHCW_PAGE_SIZE = 300; // 实测该接口接受的最大页大小

const SPORTTERY_REFERER = 'https://static.sporttery.cn/';
const SPORTTERY_PAGE_SIZE = 100; // 实测硬上限 100 条/页

function fetchLimit(opts: FetchOptions): number {
  if (opts.replay) return Number.POSITIVE_INFINITY;
  return opts.maxDraws && opts.maxDraws > 0 ? opts.maxDraws : Number.POSITIVE_INFINITY;
}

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
      const limit = fetchLimit(opts);
      let yielded = 0;
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page, { batchId: opts.batchId });
          if (json === null) return;
        } else {
          const url =
            `https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice` +
            `?name=${apiName}&pageNo=${page}&pageSize=${CWL_PAGE_SIZE}&systemType=PC`;
          json = await fetchJson(url, CWL_REFERER);
        }

        const result = (json as { result?: CwlRecord[] })?.result ?? [];
        if (result.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json, { batchId: opts.batchId });
        const ref = rawRef(code, page, { batchId: opts.batchId });

        for (const rec of result) {
          if (yielded >= limit) return;
          yield parseCwlRecord(code, rec, ref);
          yielded += 1;
        }

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

/**
 * 中彩网：福彩 2003+ 全量历史，但接口不带中奖地区。
 * 与 cwl 叠加：先写 zhcw（补全早期），再写 cwl（覆盖 2013+ 并带回 winnerRegions）。
 * 同一个 gameCode 重复 upsertDraws 是幂等的，第二轮会全量替换子表。
 *
 * 翻页终止：zhcw 在超过末页的请求里返回最后一页而非空数据，
 * 所以用 isZhcwLastPage 比对响应 pageNum。
 */
function zhcwSource(code: string, name: string, lotteryId: number): LotterySource {
  return {
    code,
    name,
    source: 'zhcw',
    async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
      const limit = fetchLimit(opts);
      let yielded = 0;
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page, { batchId: opts.batchId });
          if (json === null) return;
        } else {
          const url =
            `https://jc.zhcw.com/port/client_json.php` +
            `?callback=cb&transactionType=10001001&lotteryId=${lotteryId}` +
            `&issueCount=9000&type=0&pageNum=${page}&pageSize=${ZHCW_PAGE_SIZE}`;
          json = await fetchJsonp(url, ZHCW_REFERER);
        }

        const data = (json as { data?: ZhcwRecord[] })?.data ?? [];
        if (data.length === 0) return;
        if (isZhcwLastPage({ requestedPage: page, response: json as { pageNum?: string | number } })) return;

        if (!opts.replay) saveRaw(code, page, json, { batchId: opts.batchId });
        const ref = rawRef(code, page, { batchId: opts.batchId });

        for (const rec of data) {
          if (yielded >= limit) return;
          yield parseZhcwRecord(code, rec, ref);
          yielded += 1;
        }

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
      const limit = fetchLimit(opts);
      let yielded = 0;
      for (let page = 1; ; page++) {
        let json: unknown | null;

        if (opts.replay) {
          json = loadRaw(code, page, { batchId: opts.batchId });
          if (json === null) return;
        } else {
          const url =
            `https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry` +
            `?gameNo=${gameNo}&provinceId=0&pageSize=${SPORTTERY_PAGE_SIZE}&isVerify=1&pageNo=${page}`;
          json = await fetchJson(url, SPORTTERY_REFERER);
        }

        const list = (json as { value?: { list?: SportteryRecord[] } })?.value?.list ?? [];
        if (list.length === 0) return;

        if (!opts.replay) saveRaw(code, page, json, { batchId: opts.batchId });
        const ref = rawRef(code, page, { batchId: opts.batchId });

        for (const rec of list) {
          if (yielded >= limit) return;
          yield parseSportteryRecord(code, mainCount, rec, ref);
          yielded += 1;
        }

        if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
      }
    },
  } as LotterySource;
}

/**
 * 8 个有官方 API 的彩种。排列5 与七星彩原计划解析公告 PDF（第二阶段），
 * 实际调研发现 sporttery 的 getHistoryPageListV1 接口对这两个彩种也开放
 * 了完整历史（pl5 回溯到 04001/2004-11，qxc 到 04101/2004-05），
 * 直接走 sporttery 即可，不必为它们单独接 PDF。
 *
 * 福彩 ssq/3d/qlc 走「中彩网优先 + cwl 叠加」：中彩网补全 2003+ 早期历史，
 * cwl 用 2013+ 的中奖地区覆盖重叠区间。顺序很关键——必须先写 zhcw，
 * 再写 cwl，否则 cwl 会把中彩网早期数据覆盖掉。
 */
export const SOURCES: LotterySource[] = [
  zhcwSource('ssq', '双色球', 1),
  zhcwSource('3d', '福彩3D', 2),
  zhcwSource('qlc', '七乐彩', 3),
  cwlSource('ssq', '双色球', 'ssq'),
  cwlSource('3d', '福彩3D', '3d'),
  cwlSource('qlc', '七乐彩', 'qlc'),
  cwlSource('kl8', '快乐8', 'kl8'),
  sportterySource('dlt', '超级大乐透', '85', 5),
  sportterySource('pl3', '排列3', '35', 3),
  sportterySource('pl5', '排列5', '350133', 5),
  sportterySource('qxc', '七星彩', '04', 6),
];
