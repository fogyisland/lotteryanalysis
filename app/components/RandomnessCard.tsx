import type { ChiSquareResult, RandomnessReport, RandomnessSegment } from '@/src/lib/lottery/randomness';

/**
 * 随机性体检卡片。
 *
 * 展示的是**本彩种**的卡方检验结果：历史开奖的号码分布与理论均匀分布是否一致。
 *
 * 三个容易误读的地方，这里说清楚：
 *   1. **逐彩种独立检验** —— 8 个彩种的号码范围与玩法都不同，混在一起算
 *      毫无意义（3.8 万期是 8 个彩种加起来的总数，不是任何一个彩种的样本量）。
 *   2. **p 值与幅度是两回事** —— p 值回答「能不能拒绝均匀分布」（卡方拟合优度
 *      检验在原假设下 p 值服从均匀分布，与样本量无关），χ²/df 与最大偏离
 *      回答「偏得有多离谱」。只报 p 值会把「统计显著但幅度极小」说成开奖有问题。
 *   3. **整体偏离 ≠ 开奖机制有问题** —— 偏离也可能来自历史数据本身的口径问题。
 *      所以这里同时给出分年明细和「可信历史起点」之后的结果：
 *      大乐透就是靠这个分清了「2014 年前的公开历史数据有偏」和「近 12 年正常」。
 */
export default function RandomnessCard({ report }: { report: RandomnessReport | null }) {
  if (!report) return null;

  const rows = [
    { label: '主号码', result: report.main, range: `${report.mainMin}–${report.mainMax}` },
    ...(report.special
      ? [{
          label: '特别号码',
          result: report.special,
          range: report.specialMin !== null && report.specialMax !== null
            ? `${report.specialMin}–${report.specialMax}`
            : '—',
        }]
      : []),
  ];

  const flaggedYears = report.years.filter((y) => y.main.verdict === 'deviates');

  return (
    <section className="chart-frame" aria-labelledby="randomness-heading">
      <div className="chart-head">
        <div>
          <h3 className="chart-title" id="randomness-heading">随机性体检</h3>
          <p className="chart-sub">
            卡方检验：本彩种最近 {report.totalDraws.toLocaleString('zh-CN')} 期的号码分布，
            与理论均匀分布比较。逐彩种独立检验 —— 8 个彩种号码范围与玩法都不同，
            不能混在一起算。
          </p>
        </div>
        <span className="chart-legend-item">样本 {report.totalDraws.toLocaleString('zh-CN')} 期</span>
      </div>

      <div className="table-wrap">
        <table className="draws">
          <caption className="sr-only">各号码区间的均匀性卡方检验结果</caption>
          <thead>
            <tr>
              <th>检验对象</th>
              <th>号码范围</th>
              <th className="num">χ²/df</th>
              <th className="num">最大偏离</th>
              <th className="num">p 值</th>
              <th>结论</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <td><strong>{row.label}</strong></td>
                <td>{row.range}</td>
                <td className="num">{row.result.normalized.toFixed(3)}</td>
                <td className="num">{row.result.maxSigma.toFixed(2)}σ</td>
                <td className="num">{formatP(row.result.pValue)}</td>
                <td>
                  <span className={`admin-badge ${row.result.verdict === 'consistent' ? 'live' : 'error'}`}>
                    {row.result.verdict === 'consistent' ? '与均匀分布一致' : '存在显著偏离'}
                  </span>
                </td>
              </tr>
            ))}
            {report.trusted && (
              <tr>
                <td>
                  <strong>主号码</strong>
                  <span className="muted">（{report.trusted.label}）</span>
                </td>
                <td>{report.mainMin}–{report.mainMax}</td>
                <td className="num">{report.trusted.main.normalized.toFixed(3)}</td>
                <td className="num">{report.trusted.main.maxSigma.toFixed(2)}σ</td>
                <td className="num">{formatP(report.trusted.main.pValue)}</td>
                <td>
                  <span className={`admin-badge ${report.trusted.main.verdict === 'consistent' ? 'live' : 'error'}`}>
                    {report.trusted.main.verdict === 'consistent' ? '与均匀分布一致' : '存在显著偏离'}
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.map((row) => (
        <p key={row.label} className="muted" style={{ marginTop: '0.75rem' }}>
          <strong>{row.label}</strong>：{row.result.note}
          {row.result.hypergeometric && (
            <span>
              {' '}（无放回超几何校正：χ²/df = {row.result.hypergeometric.normalized.toFixed(3)}，
              最大偏离 {row.result.hypergeometric.maxSigma.toFixed(2)}σ，
              p = {formatP(row.result.hypergeometric.pValue)}）
            </span>
          )}
        </p>
      ))}

      {report.changePoint && (
        <p
          className={report.changePoint.detected ? 'admin-hint-note' : 'muted'}
          style={{ marginTop: '0.5rem' }}
        >
          <strong>滑动窗口变点检测</strong>：
          {report.changePoint.detected
            ? `在 ${report.changePoint.date} 附近检测到显著分布偏离（最小 p = ${formatP(report.changePoint.minPValue)}，最大 χ²/df = ${report.changePoint.maxNormalized.toFixed(3)}，CUSUM 峰值 ${report.changePoint.cusumPeak.toFixed(1)}）。`
            : `未发现结构性漂移（120 期滑动窗口最小 p = ${formatP(report.changePoint.minPValue)}，CUSUM 峰值 ${report.changePoint.cusumPeak.toFixed(1)}）。`}
        </p>
      )}

      {report.legacyOnly && report.trusted && (
        <p className="admin-hint-note" style={{ marginTop: '0.75rem' }}>
          <span aria-hidden="true">ⓘ</span>
          偏离<strong>只出现在 {report.trustedFrom} 之前的旧历史里</strong>：
          从 {report.trustedFrom} 起的 {report.trusted.draws.toLocaleString('zh-CN')} 期
          主号 χ²/df = {report.trusted.main.normalized.toFixed(3)}、最大偏离{' '}
          {report.trusted.main.maxSigma.toFixed(1)}σ，与均匀分布一致。
          这说明问题出在<strong>早期历史数据的口径</strong>（上游把旧「前区 6 + 后区 1」
          玩法期的结果改写成 5+2 形状时丢了信息），而不是近年的开奖机制 ——
          平台的频次分析、随机性检验与模型训练都从 {report.trustedFrom} 起算。
        </p>
      )}

      {report.years.length > 0 && (
        <>
          <p className="chart-title" style={{ marginTop: '1.25rem' }}>分年检验（定位偏离出现在哪一段时间）</p>
          <div className="table-wrap">
            <table className="draws">
              <caption className="sr-only">按自然年拆分的均匀性卡方检验结果</caption>
              <thead>
                <tr>
                  <th>年份</th>
                  <th className="num">期数</th>
                  <th className="num">χ²/df</th>
                  <th className="num">最大偏离</th>
                  <th className="num">p 值</th>
                  <th>结论</th>
                </tr>
              </thead>
              <tbody>
                {report.years.map((year) => (
                  <tr key={year.label}>
                    <td><strong>{year.label}</strong></td>
                    <td className="num">{year.draws}</td>
                    <td className="num">{year.main.normalized.toFixed(3)}</td>
                    <td className="num">{year.main.maxSigma.toFixed(2)}σ</td>
                    <td className="num">{formatP(year.main.pValue)}</td>
                    <td>
                      <span className={`admin-badge ${year.main.verdict === 'consistent' ? 'live' : 'error'}`}>
                        {year.main.verdict === 'consistent' ? '一致' : '显著偏离'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ marginTop: '0.5rem' }}>
            {flaggedYears.length === 0
              ? '各年份均未触发显著偏离（p ≥ 0.001）。'
              : `触发显著偏离的年份：${flaggedYears.map((y) => y.label).join('、')}。`}
            {' '}每年样本量约 {report.years[0]?.draws ?? 0} 期，
            单年的检验力弱于整体检验，属正常。
          </p>
        </>
      )}

      <p className="muted" style={{ marginTop: '0.5rem' }}>
        检验结论只说明「历史数据与均匀分布是否一致」，
        <strong>不改变下一期开奖的概率</strong> —— 每注号码的中奖概率始终由规则决定。
      </p>
    </section>
  );
}

/** p 值显示：太小就写科学计数法，别显示成 0.0000。 */
function formatP(p: number): string {
  if (p < 0.0001) return '<0.0001';
  return p.toFixed(4);
}

/** 分段结果的类型再导出，方便页面复用同一套表格样式。 */
export type { RandomnessSegment, ChiSquareResult };
