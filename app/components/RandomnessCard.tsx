import type { RandomnessReport } from '@/src/lib/lottery/randomness';

/**
 * 随机性体检卡片。
 *
 * 展示的是**本彩种**的卡方检验结果：历史开奖的号码分布与理论均匀分布是否一致。
 *
 * 两个容易误读的地方，这里说清楚：
 *   1. **逐彩种独立检验** —— 8 个彩种的号码范围与玩法都不同，混在一起算
 *      毫无意义（3.8 万期是 8 个彩种加起来的总数，不是任何一个彩种的样本量）。
 *   2. **大样本下 p 值天然很小** —— 几千期数据里，任何微小偏离都会「显著」。
 *      所以真正的判据是「最大偏离多少个标准差」：正常抽样波动约 3σ 以内。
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
                <td className="num">{row.result.pValue < 0.0001 ? '<0.0001' : row.result.pValue.toFixed(4)}</td>
                <td>
                  <span className={`admin-badge ${row.result.verdict === 'consistent' ? 'live' : 'error'}`}>
                    {row.result.verdict === 'consistent' ? '与均匀分布一致' : '存在显著偏离'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {rows.map((row) => (
        <p key={row.label} className="muted" style={{ marginTop: '0.75rem' }}>
          <strong>{row.label}</strong>：{row.result.note}
        </p>
      ))}

      <p className="muted" style={{ marginTop: '0.5rem' }}>
        检验结论只说明「历史数据与均匀分布没有可察觉的偏离」，
        <strong>不改变下一期开奖的概率</strong> —— 每注号码的中奖概率始终由规则决定。
      </p>
    </section>
  );
}
