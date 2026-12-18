import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import { numberFrequencies, recentDraws, listShardDraws, countShardDraws } from '@/app/lib/db';
import { getAnalysisData } from '@/app/lib/analysis';
import NumberChart from '@/app/game/[code]/NumberChart';
import Numbers from '@/app/game/[code]/Numbers';
import AnalysisTabs from '@/app/components/AnalysisTabs';
import RandomnessCard from '@/app/components/RandomnessCard';
import { getRandomnessReport } from '@/src/lib/lottery/randomness';
import { getTrustedHistoryFrom } from '@/src/lib/lottery/catalog';
import { getDataShards } from '@/src/lib/lottery/shards';
import { pool } from '@/src/lib/db/client';
import GameSubNav from '../GameSubNav';
import { isAnalysisTabKey } from '@/app/lib/analysis-tabs';

interface NumbersPageProps {
  params: Promise<{ code: string }>;
  /** `?tab=` 决定「多维分析」首屏显示哪个维度（可分享的深链）。 */
  searchParams: Promise<{ tab?: string }>;
}

export default async function NumbersPage({ params, searchParams }: NumbersPageProps) {
  const { code } = await params;
  const { tab } = await searchParams;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  // 旧数据分片：保留备查，但不参与任何运算。完整列表在后台「数据管理」。
  const legacyShard = getDataShards(meta.code).find((s) => s.id === 'legacy') ?? null;

  // 五组查询互相独立：并行发出（连接池有 10 条连接，不再是「一条连接排队」）。
  // 频次是全历史扫描、随机性体检要读 5000 期 —— 串行 await 时它们首尾相接，
  // 是这个页面最主要的耗时来源。
  const [frequencies, analysis, draws, randomness, legacy] = await Promise.all([
    numberFrequencies(code, meta.mainMin, meta.mainMax, meta.specialRange ?? null),
    getAnalysisData(code, meta.mainMin, meta.mainMax, meta.specialRange?.min, meta.specialRange?.max),
    recentDraws(code, 50),
    // 随机性体检：只看本彩种的数据（各彩种号码范围与玩法都不同，不能混算）
    getRandomnessReport(pool, meta.code),
    legacyShard
      ? Promise.all([listShardDraws(meta.code, 'legacy', 30), countShardDraws(meta.code, 'legacy')])
      : Promise.resolve(null),
  ]);
  const freq = frequencies.main;
  const specialFreq = frequencies.special;
  const legacyDraws = legacy?.[0] ?? [];
  const legacyCount = legacy?.[1] ?? 0;
  const trustedFrom = getTrustedHistoryFrom(meta.code);

  const numberCount = meta.mainMax - meta.mainMin + 1;
  const totalOccurrences = freq.reduce((s, r) => s + r.count, 0); // 每个号码被开出的次数之和
  const totalDraws = totalOccurrences / meta.mainCount; // 折算为开奖期数
  const avgPerNumber = totalOccurrences > 0 ? totalOccurrences / numberCount : 0; // 单号平均出现次数
  const topNumber = freq.reduce<(typeof freq)[number] | undefined>(
    (best, row) => (!best || row.count > best.count ? row : best),
    undefined,
  );

  const specialTotal = specialFreq?.reduce((s, r) => s + r.count, 0) ?? 0;
  const specialAvg = specialFreq && specialFreq.length > 0 ? specialTotal / specialFreq.length : 0;
  const topSpecial = specialFreq?.reduce<(typeof specialFreq)[number] | undefined>(
    (best, row) => (!best || row.count > best.count ? row : best),
    undefined,
  );
  const hasSpecialData = specialFreq !== null && specialTotal > 0;
  const specialLabel = meta.specialLabel;

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/app/games/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span><span>号码分析</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">历史统计 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">号码冷热分析</h1>
          <p className="page-lede">
            主号码范围 {meta.mainMin}–{meta.mainMax}
            {meta.specialRange
              ? `，${specialLabel}范围 ${meta.specialRange.min}–${meta.specialRange.max}`
              : ''}
            。当前统计覆盖 {Math.round(totalDraws).toLocaleString('zh-CN')} 期，
            每个号码历史平均出现 {avgPerNumber.toFixed(0)} 次。频次不代表下一期概率。
          </p>
        </div>
      </header>
      <GameSubNav code={code} name={meta.name} />
      {totalDraws > 0 && (
        <div className="summary-row" aria-label="频次摘要">
          <div className="summary-chip">
            <span className="chip-label">统计期数</span>
            <span className="chip-value">{Math.round(totalDraws).toLocaleString('zh-CN')}</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">平均每号出现</span>
            <span className="chip-value">{avgPerNumber.toFixed(1)} 次</span>
          </div>
          <div className="summary-chip">
            <span className="chip-label">出现最多</span>
            <span className="chip-value">{topNumber ? `${topNumber.number} · ${topNumber.count} 次` : '—'}</span>
          </div>
          {specialFreq && (
            <div className="summary-chip">
              <span className="chip-label">{specialLabel}出现最多</span>
              <span className="chip-value">
                {hasSpecialData && topSpecial ? `${topSpecial.number} · ${topSpecial.count} 次` : '—'}
              </span>
            </div>
          )}
        </div>
      )}
      {freq.every((r) => r.count === 0) ? (
        <div className="empty">
          <strong className="empty-title">暂无号码频次</strong>
          <span className="empty-text">采集开奖数据后，这里会显示每个主号码的历史出现次数。</span>
        </div>
      ) : (
        <div className="chart-frame">
          <div className="chart-head">
            <div>
              <h2 className="chart-title">历史主号码出现次数</h2>
              <p className="chart-sub">
                {trustedFrom
                  ? `统计区间为 ${trustedFrom} 之后的开奖（更早的公开历史数据已知有系统性号码偏差），柱高为该号码作为主号开出的总次数。`
                  : '统计区间覆盖全部已收录开奖，柱高为该号码作为主号开出的总次数。'}
              </p>
            </div>
            <span className="chart-legend-item">共 {numberCount} 个号码</span>
          </div>
          <NumberChart data={freq} />
        </div>
      )}

      {specialFreq && (
        hasSpecialData ? (
          <div className="chart-frame">
            <div className="chart-head">
              <div>
                <h2 className="chart-title">历史{specialLabel}出现次数</h2>
                <p className="chart-sub">
                  玉青柱高为{specialLabel}单独开出的次数（范围 {meta.specialRange!.min}–{meta.specialRange!.max}），
                  与主号码分开统计；平均每号 {specialAvg.toFixed(1)} 次。
                </p>
              </div>
              <span className="chart-legend-item">共 {specialFreq.length} 个号码</span>
            </div>
            <NumberChart data={specialFreq} tone="jade" />
          </div>
        ) : (
          <div className="empty">
            <strong className="empty-title">暂无{specialLabel}数据</strong>
            <span className="empty-text">采集到的开奖记录里还没有{specialLabel}，重新采集后会显示在这里。</span>
          </div>
        )
      )}

      <div className="section-heading">
        <div><h2>多维分析</h2><p>最近 {analysis.totalDraws} 期 · 频次、遗漏、结构、区间、趋势与尾数</p></div>
      </div>
      {analysis.totalDraws === 0 ? (
        <div className="empty">暂无开奖数据，无法生成分析</div>
      ) : (
        <AnalysisTabs data={analysis} initialTab={isAnalysisTabKey(tab) ? tab : 'frequency'} />
      )}

      <RandomnessCard report={randomness} />

      {legacyShard && legacyCount > 0 && (
        <details className="chart-frame">
          <summary className="chart-title">
            历史遗留数据分片（{legacyCount.toLocaleString('zh-CN')} 期 · 不参与统计）
          </summary>
          <p className="chart-sub" style={{ marginTop: '0.5rem' }}>
            {legacyShard.note}
          </p>
          <div className="table-wrap" style={{ marginTop: '0.75rem' }}>
            <table className="draws draws-detail">
              <caption className="sr-only">{meta.name}历史遗留数据分片的开奖号码</caption>
              <thead><tr><th>期号</th><th>开奖日期</th><th>开奖号码</th></tr></thead>
              <tbody>
                {legacyDraws.map((d) => {
                  const main: string[] = JSON.parse(d.numbers_main);
                  const special: string[] = JSON.parse(d.numbers_special);
                  return (
                    <tr key={d.issue}>
                      <td><span className="issue-cell">{d.issue}</span></td>
                      <td><span className="draw-date">{d.draw_date}</span></td>
                      <td><Numbers main={main} special={special} hasSpecial={meta.hasSpecial} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ marginTop: '0.5rem' }}>
            这里只列出该分片最近 {legacyDraws.length} 期；全部 {legacyCount.toLocaleString('zh-CN')} 期
            可在后台「数据管理」按「数据分片 = 历史遗留」筛选并导出。
          </p>
        </details>
      )}

      <div className="section-heading">
        <div><h2>近 50 期号码</h2><p>朱红表示主号码，玉青表示特别号码。</p></div>
        {draws.length > 0 && <span className="section-hint">共 {draws.length} 期</span>}
      </div>
      {draws.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">暂无开奖记录</strong>
          <span className="empty-text">在后台执行一次采集，数据写入后会自动出现在这里。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="draws draws-detail">
            <caption className="sr-only">{meta.name}最近 50 期开奖号码</caption>
            <thead><tr><th>期号</th><th>开奖日期</th><th>开奖号码</th></tr></thead>
            <tbody>
              {draws.map((d, index) => {
                const main: string[] = JSON.parse(d.numbers_main);
                const special: string[] = JSON.parse(d.numbers_special);
                return (
                  <tr key={d.issue} className={index === 0 ? 'is-latest' : undefined}>
                    <td><span className="issue-cell">{d.issue}</span>{index === 0 && <span className="latest-pill">最新</span>}</td>
                    <td><span className="draw-date">{d.draw_date}</span></td>
                    <td><Numbers main={main} special={special} hasSpecial={meta.hasSpecial} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
