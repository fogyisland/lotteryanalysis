'use client';

import { useEffect, useMemo, useState } from 'react';
import { buildCoveringDesign, CoveringError, MAX_POOL_SIZE } from '@/src/lib/lottery/covering';
import { extractFeatures, POPULAR_THRESHOLD } from '@/src/lib/lottery/features';

/**
 * 覆盖矩阵（旋转矩阵）选号工具。
 *
 * 用法：圈一个心水号码池 → 设参数 → 得到「最少注数」的覆盖组合。
 * 保证：只要池中开出 ≥ guarantee 个号，就至少有一注命中 ≥ hitTarget 个。
 *
 * 纯前端计算（算法是纯函数，无需回服务端）。
 */
export default function CoverTool({
  mainMin,
  mainMax,
  pickCount,
}: {
  mainMin: number;
  mainMax: number;
  pickCount: number;
}) {
  const [pool, setPool] = useState<number[]>([]);
  const [perBet, setPerBet] = useState(pickCount);
  const [hitTarget, setHitTarget] = useState(Math.max(2, pickCount - 2));
  const [guarantee, setGuarantee] = useState(pickCount);

  const numbers = useMemo(() => {
    const out: number[] = [];
    for (let n = mainMin; n <= mainMax; n++) out.push(n);
    return out;
  }, [mainMin, mainMax]);

  const toggle = (n: number) => {
    setPool((prev) => {
      if (prev.includes(n)) return prev.filter((x) => x !== n);
      if (prev.length >= MAX_POOL_SIZE) return prev;
      return [...prev, n].sort((a, b) => a - b);
    });
  };

  const [design, setDesign] = useState<ReturnType<typeof buildCoveringDesign> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [computing, setComputing] = useState(false);

  // 覆盖矩阵是同步的贪心算法，大号码池下可能很慢：
  // 不再是每次改参数就同步重算（会卡住输入），而是防抖后异步算并给出计算中提示。
  useEffect(() => {
    if (pool.length < perBet) {
      setDesign(null);
      setError(null);
      setComputing(false);
      return;
    }
    let cancelled = false;
    setComputing(true);
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      try {
        const next = buildCoveringDesign({ pool, pickCount: perBet, hitTarget, guarantee });
        if (!cancelled) {
          setDesign(next);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setDesign(null);
          setError(caught instanceof CoveringError ? caught.message : '参数不合法');
        }
      } finally {
        if (!cancelled) setComputing(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pool, perBet, hitTarget, guarantee]);

  const isError = error !== null;
  const result = isError ? null : design;

  return (
    <div className="cover-tool">
      <section className="settings-card" aria-labelledby="cover-pool">
        <div className="settings-card-head">
          <div>
            <h3 id="cover-pool">① 选心水号码池</h3>
            <p className="muted">
              点号码加入/移出号码池（最多 {MAX_POOL_SIZE} 个，当前 {pool.length} 个）。
              号码池是你认为「可能开出」的那批号 —— 覆盖矩阵只在这个池子里挑号。
            </p>
          </div>
        </div>

        <div className="cover-number-grid">
          {numbers.map((n) => {
            const picked = pool.includes(n);
            return (
              <button
                key={n}
                type="button"
                className={`cover-number${picked ? ' picked' : ''}`}
                onClick={() => toggle(n)}
                aria-pressed={picked}
              >
                {String(n).padStart(2, '0')}
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-card" aria-labelledby="cover-params">
        <div className="settings-card-head">
          <div>
            <h3 id="cover-params">② 设参数</h3>
            <p className="muted">
              目标：池中开出 ≥「保证」个号时，至少有一注命中 ≥「目标命中」个。
            </p>
          </div>
        </div>

        <div className="settings-grid-3">
          <label className="admin-filter-field">
            <span>每注号码数</span>
            <input
              type="number"
              value={perBet}
              min={1}
              max={pool.length || pickCount}
              onChange={(event) => setPerBet(Math.max(1, Number(event.target.value) || 1))}
            />
          </label>
          <label className="admin-filter-field">
            <span>目标命中（每注至少中几个）</span>
            <input
              type="number"
              value={hitTarget}
              min={1}
              max={perBet}
              onChange={(event) => setHitTarget(Math.max(1, Number(event.target.value) || 1))}
            />
          </label>
          <label className="admin-filter-field">
            <span>保证（池中至少开几个）</span>
            <input
              type="number"
              value={guarantee}
              min={hitTarget}
              max={pool.length || pickCount}
              onChange={(event) => setGuarantee(Math.max(1, Number(event.target.value) || 1))}
            />
          </label>
        </div>
      </section>

      {computing && (
        <p className="muted" role="status">
          <span className="spinner" aria-hidden="true" /> 正在计算覆盖矩阵…
        </p>
      )}

      {isError && (
        <p className="collect-error" role="alert">{error}</p>
      )}

      {!result && !isError && !computing && (
        <p className="muted">号码池至少要有 {perBet} 个号才能生成。</p>
      )}

      {result && (
        <section className="settings-card" aria-labelledby="cover-result" aria-busy={computing}>
          <div className="settings-card-head">
            <div>
              <h3 id="cover-result">③ 覆盖矩阵</h3>
              <p className="muted">
                共 <strong>{result.totalBets}</strong> 注（全排列要 {result.exhaustiveBets} 注，
                省 {(100 - Math.round((result.totalBets / Math.max(1, result.exhaustiveBets)) * 100))}% ·
                理论下界 ≥ {result.lowerBound} 注
                {result.prunedCount > 0 ? ` · 已消冗余 ${result.prunedCount} 注` : ''}）·
                覆盖校验 {result.verified ? '通过 ✓' : '未通过 ✗'}
                （{result.coveredCount}/{result.universeSize} 个保证组合）
              </p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="draws draws-detail table-cards">
              <caption className="sr-only">覆盖矩阵生成的注与形态评估</caption>
              <thead>
                <tr>
                  <th>注</th>
                  <th>号码</th>
                  <th className="num">和值</th>
                  <th className="num">跨度</th>
                  <th className="num">AC 值</th>
                  <th className="num">热选度</th>
                  <th>提示</th>
                </tr>
              </thead>
              <tbody>
                {result.bets.map((bet, index) => {
                  const features = extractFeatures(bet, { mainMin, mainMax });
                  const hot = features.popularity > POPULAR_THRESHOLD;
                  return (
                    <tr key={`${index}-${bet.join('-')}`}>
                      <td>{index + 1}</td>
                      <td data-label="号码">
                        <span className="combo-balls">
                          {bet.map((n) => (
                            <span className="ball ball-sm" key={n}>{String(n).padStart(2, '0')}</span>
                          ))}
                        </span>
                      </td>
                      <td className="num" data-label="和值">{features.sum}</td>
                      <td className="num" data-label="跨度">{features.span}</td>
                      <td className="num" data-label="AC 值">{features.acValue}</td>
                      <td className="num" data-label="热选度">{features.popularity}</td>
                      <td data-label="提示">
                        {hot ? (
                          <span className="muted" title={features.popularityReasons.join('；')}>
                            偏大众（{features.popularityReasons[0] ?? '形态常见'}）
                          </span>
                        ) : (
                          <span className="muted">形态分散</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="muted">
            覆盖矩阵<strong>不提高中奖率</strong> —— 每注的概率与随便买一注完全一样。
            它省的是「为了保证某个命中程度而必须买的注数」。
            「热选度」提示的是另一件事：同样中奖时，偏大众的号码更容易与人分奖。
          </p>
        </section>
      )}
    </div>
  );
}
