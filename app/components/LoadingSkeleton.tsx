/**
 * 页面骨架屏（loading.tsx 共用）。
 *
 * 为什么要有它：数据页都要现查 MySQL（号码分析页一次跑 8 个聚合），
 * 弱网 / 数据库慢时点进去是几秒白屏，用户不知道点击是否生效。
 * 骨架屏给出「页面结构 + 正在加载」的即时反馈。
 *
 * 只用 div，不带任何脚本；`aria-busy` + `role="status"` 让读屏也能感知。
 */
interface LoadingSkeletonProps {
  /** 摘要卡片数量（0 表示不显示） */
  cards?: number;
  /** 正文行数 */
  rows?: number;
  /** 每行分几列 */
  columns?: number;
  /** 顶部是否显示面包屑 + 标题骨架 */
  header?: boolean;
}

export default function LoadingSkeleton({
  cards = 4,
  rows = 8,
  columns = 5,
  header = true,
}: LoadingSkeletonProps) {
  return (
    <div className="sk-shell" role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">正在加载数据…</span>
      {header && (
        <div className="sk-header">
          <div className="sk-bone sk-crumb" />
          <div className="sk-bone sk-title" />
          <div className="sk-bone sk-lede" />
        </div>
      )}
      {cards > 0 && (
        <div className="sk-grid">
          {Array.from({ length: cards }, (_, index) => (
            <div className="sk-bone sk-card" key={`card-${index}`} />
          ))}
        </div>
      )}
      <div className="sk-table" aria-hidden="true">
        <div className="sk-bone sk-row sk-row-head" />
        {Array.from({ length: rows }, (_, row) => (
          <div className="sk-row" key={`row-${row}`}>
            {Array.from({ length: columns }, (_, column) => (
              <div className="sk-bone sk-cell" key={`cell-${row}-${column}`} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
