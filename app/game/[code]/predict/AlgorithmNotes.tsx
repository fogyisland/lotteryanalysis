import { GAME_META } from '../../../../src/lib/predict/game-meta';
import { getSpecialLabel, type GameCode } from '../../../lib/games';

/**
 * 预测页的算法说明。内容与 `docs/predict-algorithms.md` 保持一致：
 * 讲清楚「输入是什么、每一步算什么、哪些地方是启发式」，
 * 避免把统计评分误解成中奖概率。
 */
export default function AlgorithmNotes({ gameCode }: { gameCode: string }) {
  const meta = GAME_META[gameCode as GameCode];
  if (!meta) return null;

  const specialLabel = getSpecialLabel(gameCode);
  const hasSpecial = meta.specialPick !== null && meta.specialMin !== null && meta.specialMax !== null;
  const specialCenter = hasSpecial ? Math.floor((meta.specialMin! + meta.specialMax!) / 2) : 0;
  const positional = meta.positional === true;
  const groupPlay = meta.groupPlay === true;

  return (
    <section className="algorithm-notes">
      <div className="section-heading">
        <div>
          <h2>算法说明</h2>
          <p>把每一步写清楚：模型只对历史频率/转移做统计打分，输出不是中奖概率，也不构成投注建议。</p>
        </div>
      </div>

      <details open>
        <summary>1. 数据窗口与方向</summary>
        <p>
          每次预测读取最近 5000 期，按开奖日期<strong>从旧到新</strong>排列。主号和特别号
          （{specialLabel}）分开读取：{specialLabel}存在 <code>numbers_special</code>，
          与主号池不混用。最近一期在数组末尾，因此所有“上一期 → 下一期”的转移都以末尾为基准。
        </p>
        <ul>
          <li>主号范围：{meta.mainMin}–{meta.mainMax}，每期 {meta.mainPick} 个。</li>
          {hasSpecial && (
            <li>{specialLabel}范围：{meta.specialMin}–{meta.specialMax}，每期 {meta.specialPick} 个。</li>
          )}
          <li>数字型彩种的 0 是合法号码，会在进入模型前映射到 1..N 的索引空间，输出时再映射回来。</li>
        </ul>
      </details>

      <details>
        <summary>2. 贝叶斯分支（James-Stein 多项分布收缩）</summary>
        <p>
          基于 Hausser &amp; Strimmer (2009) 的 James-Stein 多项分布经验贝叶斯估计，
          按样本量与偏离均匀分布的方差比自动计算最优收缩强度
          <code>λ* ∈ [0, 1]</code>，将全历史频率向均匀目标 <code>1/N</code> 收缩。
          袋模型彩种再乘以每期开号数，还原为“每个号码开出来的概率”；按位彩种每位独立归一。
          若历史偏离只是抽样噪声，<code>λ*</code> 自动趋近 1；只有长期频次真的偏离基频时才会拉开差距。
        </p>
      </details>

      <details>
        <summary>3. 马尔可夫分支（条件共现 / 按位转移）</summary>
        <p>
          {positional ? (
            <>
              数字型彩种（3D / 排列3 / 排列5 / 七星彩）按位建模：每位建立独立的转移矩阵
              <code>T_k[i][j] = count(第 k 位 j 紧跟 i) / count(第 k 位 i)</code>，
              加 0.01 平滑后取最近一期对应位置的号码作为状态，输出分位分布。
            </>
          ) : (
            <>
              袋模型彩种（双色球 / 大乐透 / 七乐彩 / 快乐8 等）号码无序，统一计算号码级条件共现
              <code>P(下期出现 j | 最新一期包含 i)</code>，并加入强先验（强度 50）向基准概率收缩，
              避免稀疏转移计数过拟合。
            </>
          )}
          {hasSpecial && ` ${specialLabel}区同样使用独立号池的条件共现与强先验。`}
        </p>
      </details>

      <details>
        <summary>4. 深度学习分支（LSTM，可缺省）</summary>
        <p>
          把最近 20 期编码成多热向量，输入 LSTM 得到输出，再用温度参数标定。
          袋模型彩种是“每个号码是否出现”，数字型彩种是“每一位取哪个数字”的分位编码；
          训练采用「训练集 / 早停集 / 留出集」三段切分（中间留出隔离窗口），
          训练结束恢复早停集最优 epoch 权重，且新模型必须在留出集上<strong>显著优于均匀基准</strong>
          （z &lt; -1.96）及当前模型才替换 <code>data/models/&lt;彩种&gt;-model.json</code>。
          {specialLabel}区若单独训练过，会加载独立的 <code>&lt;彩种&gt;-special-model.json</code>。
          未训练/未加载时使用<strong>均匀分布</strong>代替，保证同一份数据得到可复现的结果。
        </p>
      </details>

      <details>
        <summary>5. 权重、融合与自动均匀收缩</summary>
        <p>
          手动模式直接使用三者权重（和为 1）。自适应模式对可回测分支（贝叶斯、马尔可夫）回看 K 期，
          计算 Brier Score：<code>BS = (1/K) Σ (P(i) - y(i))²</code>，用
          <code>w ∝ e^(-γ·BS)</code> 分配份额；深度学习分支在有可用模型时固定占 1/3 先验份额。
          融合后先经过历史 walk-forward 校准回归自动确定收缩比例 <code>λ</code>（取与设定下限的较大值），
          执行 <code>S_final = (1-λ)·S + λ·baseRate</code>，防止公平开奖下的抽样噪声虚高「期望命中」。
        </p>
        <p>
          {specialLabel}区有独立模型时融合贝叶斯、马尔可夫与深度学习三路；
          没有独立模型时只融合贝叶斯与马尔可夫两路，并同样做自动均匀收缩。
        </p>
      </details>

      <details>
        <summary>6. 组合搜索与规则罚分</summary>
        {positional ? (
          <p>
            <strong>直选</strong>（默认）：每一位各自在评分最高的若干数字里做 beam search，
            得到有序的 {meta.mainPick} 位组合——排列一致才算命中。
            {groupPlay && <>切到<strong>组选</strong>时，把分位分布折叠成整体热度，按号码组合生成。</>}
            然后按彩种规则计算罚分：
          </p>
        ) : (
          <p>
            先在评分最高的 <code>N = 选号数 + 10</code> 个号码里做 beam search（宽度 100），
            每扩展一位就把分数累加 <code>ln(score)</code>，并按号码集合去重，避免排列重复占满 beam。
            然后按彩种规则计算罚分：
          </p>
        )}
        <ul>
          <li>冷热比：最近 30 期出现次数前 33% 记为热号，统计组合里的热号个数；</li>
          <li>奇偶比、和值区间、跨度区间；</li>
          <li>违规量按区间宽度归一化后乘以规则权重，从组合分数里扣除。</li>
        </ul>
        <p>因此“排名靠前”是当前权重 + 规则下的相对排序，不是概率排序。</p>
      </details>

      {hasSpecial && (
        <details>
          <summary>7. {specialLabel}预测与关联分析</summary>
          <p>
            {specialLabel}使用独立号码池，输出每个号码的融合评分与推荐号码。关联分析是纯历史统计，
            不参与打分，仅用于解释：
          </p>
          <ul>
            <li>奇偶、大小（≤ {specialCenter} 记小）分布；</li>
            <li>相邻两期转移次数（旧 → 新）与重号率；</li>
            <li>与主号奇数个数奇偶一致的比例；</li>
            <li>每个号码出现当期的主号和值均值、当前遗漏期数。</li>
          </ul>
        </details>
      )}

      <details>
        <summary>{hasSpecial ? '8' : '7'}. 复式展开</summary>
        <p>
          单式形态是 {meta.mainPick}{hasSpecial ? `+${meta.specialPick}` : ''}。
          {positional
            ? `直选复式是「每位多选」的笛卡尔积：注数 = (1+每位加号数)^${meta.mainPick}`
            : `加号后按组合数展开：注数 = C(主号数, ${meta.mainPick})`}
          {hasSpecial ? ` × C(${specialLabel}数, ${meta.specialPick})` : ''}。
          例如双色球 7+2 = C(7,6) × C(2,1) = 14 注。为保证响应体积可控，每张票最多返回
          60 注明细，其余只给出注数。
        </p>
      </details>
    </section>
  );
}
