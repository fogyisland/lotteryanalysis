import type { ForwardModelEvaluation } from '../../../../src/lib/predict/forward-model-eval';

function metric(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '—';
}

export default function ForwardEvalPanel({
  evaluation,
  isBetter,
}: {
  evaluation: ForwardModelEvaluation;
  isBetter: boolean;
}) {
  const hasResults = evaluation.modelMetrics !== null;
  return (
    <section className="section-stack">
      <div className="section-heading">
        <div>
          <h2>快乐8 LSTM 前瞻评估</h2>
          <p>
            仅统计训练数据截止期之后的开奖；每期预测只读取该期开奖之前的数据。
            Brier 越低越好，平均命中数按选十与 80 选 20 计算。结果用于评估历史表现，不代表未来中奖概率。
          </p>
        </div>
      </div>

      <div className="predict-model-bar">
        <strong>评估模型</strong>
        <code>{evaluation.version ?? '无可用模型'}</code>
        <span>· 训练数据截止 {evaluation.trainedThrough ?? '未知'}</span>
        <span>· 合格前瞻开奖 {evaluation.eligibleDraws} 期</span>
      </div>

      {!hasResults ? (
        <div className="empty">
          {evaluation.trainedThrough
            ? '模型训练截止期之后尚未积累 100 期有效开奖，或评估模型无法正常加载。需要固定窗口完整后才会给出比较结论。'
            : '模型缺少可识别的训练数据截止期，无法安全地进行前瞻评估。请重新训练并保留模型元数据。'}
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="draws draws-detail">
              <caption className="sr-only">快乐8模型与基准的前瞻评估结果</caption>
              <thead>
                <tr><th>策略</th><th className="num">样本数</th><th className="num">Brier</th><th className="num">命中数均值（选十）</th></tr>
              </thead>
              <tbody>
                <tr><td>LSTM</td><td className="num">{evaluation.modelMetrics!.samples}</td><td className="num">{metric(evaluation.modelMetrics!.brier)}</td><td className="num">{metric(evaluation.modelMetrics!.averageHits)}</td></tr>
                <tr><td>全历史频率基线</td><td className="num">{evaluation.frequencyMetrics!.samples}</td><td className="num">{metric(evaluation.frequencyMetrics!.brier)}</td><td className="num">{metric(evaluation.frequencyMetrics!.averageHits)}</td></tr>
                <tr><td>均匀随机基准</td><td className="num">{evaluation.uniformMetrics!.samples}</td><td className="num">{metric(evaluation.uniformMetrics!.brier)}</td><td className="num">{metric(evaluation.uniformMetrics!.averageHits)}</td></tr>
              </tbody>
            </table>
          </div>
          <div className="predict-model-bar">
            <strong>与频率基线配对比较</strong>
            <span>{formatPairedDifference(evaluation.pairedBrierVsFrequency, '频率')}</span>
          </div>
          <div className="predict-model-bar">
            <strong>与均匀随机基准配对比较</strong>
            <span>{formatPairedDifference(evaluation.pairedBrierVsUniform, '随机')}</span>
            <strong>{isBetter ? '显著优于两个基准' : '未显示显著优势'}</strong>
          </div>
          <p className="page-lede">
            命中数分布（样本数）：{' '}
            {Object.entries(evaluation.modelMetrics!.hitCounts)
              .filter(([, count]) => count > 0)
              .map(([hits, count]) => `${hits} 中 ${count} 期`)
              .join(' · ')}
          </p>
          <p className="muted">
            参考结论口径：固定训练截止后的前 100 期开奖，LSTM 的配对 Brier 同时显著优于全历史频率与均匀基准（z &lt; -2.58）才算「显著优于」。
            本评估<strong>只作参考，不拦截预测</strong>：当前 LSTM 模型默认参与自适应融合（固定先验份额）；
            若评估未显示优势，可在预测表单切手动权重调低或关闭深度学习分支。
          </p>
          <p className="muted">
            评估结果按模型版本存入数据库（同版本 + 同训练快照直接复用存档），刷新页面、重启服务都不会重复计算。
          </p>
        </>
      )}
    </section>
  );
}

function formatPairedDifference(
  comparison: ForwardModelEvaluation['pairedBrierVsFrequency'],
  baselineName: string,
): string {
  if (!comparison) return '配对样本不足';
  const z = Number.isFinite(comparison.z) ? comparison.z.toFixed(2) : '∞';
  return `Brier 差（LSTM − ${baselineName}，负值较好） ${metric(comparison.mean)} · z=${z} · n=${comparison.n}`;
}
