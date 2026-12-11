import { notFound } from 'next/navigation';
import { getGameMeta } from '../../../lib/games';
import { mainNumberFrequency, specialNumberFrequency, recentDraws } from '../../../lib/db';
import { getAnalysisData } from '../../../lib/analysis';
import NumberChart from '../NumberChart';
import Numbers from '../Numbers';
import AnalysisTabs from '../../../components/AnalysisTabs';
import RandomnessCard from '../../../components/RandomnessCard';
import { getRandomnessReport } from '../../../../src/lib/lottery/randomness';
import { getTrustedHistoryFrom } from '../../../../src/lib/lottery/catalog';
import { pool } from '../../../../src/lib/db/client';

export default async function NumbersPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  const freq = await mainNumberFrequency(code, meta.mainMin, meta.mainMax);
  const specialFreq = meta.specialRange
    ? await specialNumberFrequency(code, meta.specialRange.min, meta.specialRange.max)
    : null;
  const analysis = await getAnalysisData(code, meta.mainMin, meta.mainMax, meta.specialRange?.min, meta.specialRange?.max);
  const draws = await recentDraws(code, 50);
  // 随机性体检：只看本彩种的数据（各彩种号码范围与玩法都不同，不能混算）
  const randomness = await getRandomnessReport(pool, code);
  const trustedFrom = getTrustedHistoryFrom(code);

  const numberCount = meta.mainMax - meta.mainMin + 1;
  const totalOccurrences = freq.reduce((s, r) => s + r.count, 0);
  const totalDraws = totalOccurrences / meta.mainCount;
  const avgPerNumber = totalOccurrences > 0 ? totalOccurrences / numberCount : 0;
  const hasSpecialData = specialFreq !== null && specialFreq.some((r) => r.count > 0);

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <a href="/game">数据中心</a><span aria-hidden="true">/</span>
        <a href={`/game/${code}`}>{meta.name}</a><span aria-hidden="true">/</span><span>号码分析</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">历史统计 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">号码冷热分析</h1>
          <p className="page-lede">
            主号码范围 {meta.mainMin}–{meta.mainMax}
            {meta.specialRange ? `，${meta.specialLabel}范围 ${meta.specialRange.min}–${meta.specialRange.max}` : ''}
            。当前统计覆盖 {Math.round(totalDraws).toLocaleString('zh-CN')} 期，
            每个号码历史平均出现 {avgPerNumber.toFixed(0)} 次。频次不代表下一期概率。
          </p>
        </div>
      </header>
      {freq.every((r) => r.count === 0) ? (
        <div className="empty">暂无数据</div>
      ) : (
        <div className="chart-frame">
          <p className="chart-title">历史主号码出现次数</p>
          <NumberChart data={freq} />
        </div>
      )}

      {specialFreq && hasSpecialData && (
        <div className="chart-frame">
          <p className="chart-title">历史{meta.specialLabel}出现次数</p>
          <NumberChart data={specialFreq} tone="jade" />
        </div>
      )}

      {trustedFrom && (
        <p className="muted" style={{ marginTop: '0.5rem' }}>
          频次统计只计入 <strong>{trustedFrom}</strong> 之后的开奖数据 ——
          更早的公开历史数据已知有系统性号码偏差，计入会让冷热结论失真。
        </p>
      )}

      <div className="section-heading">
        <div>
          <h2>多维分析</h2>
          <p>最近 {analysis.totalDraws} 期 · 频次、遗漏、结构、区间、趋势与尾数</p>
        </div>
      </div>
      {analysis.totalDraws === 0 ? (
        <div className="empty">暂无开奖数据，无法生成分析</div>
      ) : (
        <AnalysisTabs data={analysis} />
      )}

      <RandomnessCard report={randomness} />

      <div className="section-heading">
        <div><h2>近 50 期号码</h2><p>朱红表示主号码，玉青表示特别号码。</p></div>
      </div>
      {draws.length === 0 ? (
        <div className="empty">暂无数据</div>
      ) : (
        <div className="table-wrap">
          <table className="draws">
            <thead>
              <tr><th>期号</th><th>开奖日期</th><th>开奖号码</th></tr>
            </thead>
            <tbody>
              {draws.map((d, index) => {
                const main: string[] = JSON.parse(d.numbers_main);
                const special: string[] = JSON.parse(d.numbers_special);
                return (
                  <tr key={d.issue}>
                    <td><span className="issue-cell">{d.issue}</span>{index === 0 && <span className="latest-pill">最新</span>}</td>
                    <td>{d.draw_date}</td>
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
