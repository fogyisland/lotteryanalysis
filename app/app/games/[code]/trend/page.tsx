import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import { queryTrendBuckets, queryTrendAggregate } from '@/app/lib/db';
import {
  MAX_DRAW_BUCKETS,
  TREND_GRANULARITIES,
  TREND_GRANULARITY_LABELS,
  TREND_PRESETS,
  TREND_PRESET_LABELS,
  baselineFrom,
  buildSummary,
  computeBuckets,
  formatCount,
  formatMoney,
  formatPct,
  fromKeyFor,
  parseTrendQuery,
  pctTone,
  snapFrom,
  snapToExclusive,
  type TrendBucket,
  type TrendGranularity,
  type TrendPreset,
  type TrendQuery,
} from '@/app/lib/trend';
import TrendChart from '@/app/game/[code]/TrendChart';
import GameSubNav from '../GameSubNav';

const CHART_SALES_LABEL: Record<TrendGranularity, string> = {
  year: '年度销量',
  month: '月度销量',
  draw: '单期销量',
};

const COMPARE_LABEL: Record<TrendGranularity, string> = {
  year: '较上年',
  month: '环比',
  draw: '较上期',
};

function trendHref(
  code: string,
  granularity: TrendGranularity,
  options: { preset?: TrendPreset; from?: string | null; to?: string | null },
): string {
  const params = new URLSearchParams({ g: granularity });
  if (options.preset && options.preset !== 'all') params.set('range', options.preset);
  if (options.from) params.set('from', options.from);
  if (options.to) params.set('to', options.to);
  return `/app/games/${code}/trend?${params.toString()}`;
}

/** 切换粒度时保留用户当前选的区间（自定义日期优先，其次快捷区间）。 */
function granularityHref(code: string, granularity: TrendGranularity, query: TrendQuery): string {
  if (query.from !== null || query.to !== null) {
    return trendHref(code, granularity, { from: query.from, to: query.to });
  }
  return trendHref(code, granularity, { preset: query.preset });
}

function rangeLabel(query: TrendQuery): string {
  if (query.from !== null && query.to !== null) return `${query.from} – ${query.to}`;
  if (query.from !== null) return `${query.from} 起`;
  if (query.to !== null) return `至 ${query.to}`;
  return '全部历史';
}

function PctCell({ value }: { value: number | null }) {
  return <span className={`trend-pct ${pctTone(value)}`.trim()}>{formatPct(value)}</span>;
}

/** 销售额单元格：值 + 缺失期数标记（缺失期不计入合计/均值）。 */
function SalesCell({ bucket }: { bucket: TrendBucket }) {
  const missing = bucket.drawCount - bucket.salesCount;
  return (
    <>
      {formatMoney(bucket.salesTotalCents)}
      {missing > 0 && <span className="trend-missing">{missing} 期缺</span>}
    </>
  );
}

function TrendTable({ buckets, granularity }: { buckets: TrendBucket[]; granularity: TrendGranularity }) {
  // 明细表按时间倒序，最新的一行在最上面；图表仍按时间正序。
  const rows = [...buckets].reverse();

  if (granularity === 'draw') {
    return (
      <div className="table-wrap">
        <table className="data-table trend-table">
          <caption className="sr-only">按期销量与奖池明细</caption>
          <thead>
            <tr>
              <th>开奖日</th>
              <th>期号</th>
              <th className="num">销售额</th>
              <th className="num">奖池</th>
              <th className="num">{COMPARE_LABEL.draw}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((bucket) => (
              <tr key={bucket.key}>
                <td><span className="draw-date">{bucket.shortLabel}</span></td>
                <td><span className="issue-cell">{bucket.issue ?? '—'}</span></td>
                <td className="num"><SalesCell bucket={bucket} /></td>
                <td className="num">{formatMoney(bucket.avgPoolCents)}</td>
                <td className="num"><PctCell value={bucket.momPct} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table className="data-table trend-table">
        <caption className="sr-only">{TREND_GRANULARITY_LABELS[granularity]}销量与奖池明细</caption>
        <thead>
          <tr>
            <th>{granularity === 'year' ? '年份' : '月份'}</th>
            <th className="num">期数</th>
            <th className="num">销售额</th>
            <th className="num">单期均销</th>
            <th className="num">平均奖池</th>
            <th className="num">峰值奖池</th>
            <th className="num">{COMPARE_LABEL[granularity]}</th>
            {granularity === 'month' && <th className="num">同比</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((bucket) => (
            <tr key={bucket.key}>
              <td>{bucket.label}</td>
              <td className="num">{formatCount(bucket.drawCount)}</td>
              <td className="num"><SalesCell bucket={bucket} /></td>
              <td className="num">{formatMoney(bucket.avgSalesCents)}</td>
              <td className="num">{formatMoney(bucket.avgPoolCents)}</td>
              <td className="num">{formatMoney(bucket.maxPoolCents)}</td>
              <td className="num"><PctCell value={bucket.momPct} /></td>
              {granularity === 'month' && <td className="num"><PctCell value={bucket.yoyPct} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function TrendPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  const query = parseTrendQuery(await searchParams);
  const snappedFrom = snapFrom(query.granularity, query.from);
  const baseline = baselineFrom(query.granularity, snappedFrom);
  const toExclusive = snapToExclusive(query.granularity, query.to);

  const [rawBuckets, aggregate] = await Promise.all([
    queryTrendBuckets(code, query.granularity, baseline, toExclusive),
    queryTrendAggregate(code, snappedFrom, toExclusive),
  ]);

  const buckets = computeBuckets(rawBuckets, query.granularity, fromKeyFor(query.granularity, snappedFrom));
  const summary = buildSummary(aggregate, buckets.length);
  const hasData = buckets.length > 0 && summary.drawCount > 0;
  const isDrawTruncated = query.granularity === 'draw' && summary.drawCount > buckets.length;

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/app/games/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span><span>销量与奖池</span>
      </nav>

      <header className="page-intro">
        <div>
          <span className="eyebrow">{TREND_GRANULARITY_LABELS[query.granularity]}数据 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">销量与奖池走势</h1>
          <p className="page-lede">
            按年、月或单期汇总销售额与奖池，可切换粒度并限定区间。
            环比是相邻两个周期对比；同比只用于月度，和去年同月比较。
            区间会自动对齐到整年 / 整月，避免出现残缺的周期。
          </p>
        </div>
      </header>

      <GameSubNav code={code} name={meta.name} />

      <div className="trend-controls">
        <div className="trend-control-row">
          <span className="trend-control-label">粒度</span>
          <nav className="trend-pills" aria-label="统计粒度">
            {TREND_GRANULARITIES.map((granularity) => (
              <Link
                key={granularity}
                href={granularityHref(code, granularity, query)}
                className={`trend-pill${granularity === query.granularity ? ' active' : ''}`}
                aria-current={granularity === query.granularity ? 'page' : undefined}
              >
                {TREND_GRANULARITY_LABELS[granularity]}
              </Link>
            ))}
          </nav>
        </div>

        <div className="trend-control-row">
          <span className="trend-control-label">区间</span>
          <nav className="trend-pills" aria-label="快捷区间">
            {TREND_PRESETS.map((preset) => {
              const isActive = query.from === null && query.to === null
                ? preset === 'all'
                : false;
              return (
                <Link
                  key={preset}
                  href={trendHref(code, query.granularity, { preset })}
                  className={`trend-pill${isActive ? ' active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                >
                  {TREND_PRESET_LABELS[preset]}
                </Link>
              );
            })}
          </nav>
        </div>

        <form className="trend-range-form" method="get" action={`/app/games/${code}/trend`}>
          <input type="hidden" name="g" value={query.granularity} />
          <label className="trend-date-field">
            <span>开始日期</span>
            <input type="date" name="from" defaultValue={query.from ?? ''} />
          </label>
          <label className="trend-date-field">
            <span>结束日期</span>
            <input type="date" name="to" defaultValue={query.to ?? ''} />
          </label>
          <button type="submit" className="btn">应用区间</button>
          {(query.from !== null || query.to !== null) && (
            <Link className="trend-clear" href={trendHref(code, query.granularity, {})}>清除</Link>
          )}
        </form>
      </div>

      {!hasData ? (
        <div className="empty">
          <strong className="empty-title">所选区间没有开奖数据</strong>
          <span className="empty-text">
            换一个区间，或先在后台完成一次采集（历史数据可用「拉取全部历史」补齐）。
          </span>
        </div>
      ) : (
        <>
          <div className="summary-row" aria-label="趋势摘要">
            <div className="summary-chip">
              <span className="chip-label">统计区间</span>
              <span className="chip-value">{rangeLabel(query)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">期数</span>
              <span className="chip-value">{formatCount(summary.drawCount)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">销售额合计</span>
              <span className="chip-value">{formatMoney(summary.totalSalesCents)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">单期均销</span>
              <span className="chip-value">{formatMoney(summary.avgSalesCents)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">平均奖池</span>
              <span className="chip-value">{formatMoney(summary.avgPoolCents)}</span>
            </div>
            <div className="summary-chip">
              <span className="chip-label">峰值奖池</span>
              <span className="chip-value">{formatMoney(summary.maxPoolCents)}</span>
            </div>
          </div>

          {summary.salesCoveragePct < 100 && (
            <p className="trend-note">
              所选区间共 {formatCount(summary.drawCount)} 期，其中 {formatCount(summary.salesCount)} 期带销售额记录
              （{summary.salesCoveragePct}%）。缺失期不计入销售额合计与均值，折线在缺失处断开。
            </p>
          )}

          {summary.salesCount === 0 && (
            <p className="trend-note">所选区间的开奖记录都没有销售额字段，图表只显示奖池曲线。</p>
          )}

          {isDrawTruncated && (
            <p className="trend-note">
              该区间共 {formatCount(summary.drawCount)} 期，超过 {MAX_DRAW_BUCKETS} 期的图表上限，
              下方只展示最近 {formatCount(buckets.length)} 期；上方汇总仍按全部期数统计。
              查看完整走势建议切换到
              <Link href={granularityHref(code, 'month', query)}>「月度」</Link>。
            </p>
          )}

          <div className="chart-frame">
            <div className="chart-head">
              <div>
                <h3 className="chart-title">{TREND_GRANULARITY_LABELS[query.granularity]}销售额与平均奖池</h3>
                <p className="chart-sub">左轴为销售额（{CHART_SALES_LABEL[query.granularity]}），右轴为平均奖池，虚线表示奖池。</p>
              </div>
              <div className="chart-legend" aria-hidden="true">
                <span className="chart-legend-item"><i className="chart-legend-swatch sales" />{CHART_SALES_LABEL[query.granularity]}</span>
                <span className="chart-legend-item"><i className="chart-legend-swatch pool" />平均奖池</span>
              </div>
            </div>
            <TrendChart data={buckets} granularity={query.granularity} />
          </div>

          <div className="section-heading">
            <div>
              <h2>明细</h2>
              <p>按期或按月展开，最新周期在最上面；移动端可左右滑动查看全部列。</p>
            </div>
            <span className="section-hint">
              共 {formatCount(buckets.length)} 个{TREND_GRANULARITY_LABELS[query.granularity]}周期
            </span>
          </div>
          <TrendTable buckets={buckets} granularity={query.granularity} />
        </>
      )}
    </>
  );
}
