import { GAMES } from '../lib/games';
import { gameSummary } from '../lib/db';

function fmtYuan(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toLocaleString('en-US')} 元`;
}

export default async function HomePage() {
  const rows = await Promise.all(
    GAMES.map(async (g) => ({ meta: g, summary: await gameSummary(g.code) })),
  );

  const totals = rows.reduce(
    (acc, r) => {
      acc.draws += r.summary?.count ?? 0;
      if (r.summary?.total_sales) acc.sales += r.summary.total_sales;
      return acc;
    },
    { draws: 0, sales: 0 },
  );

  return (
    <>
      <h2>彩种概览</h2>
      <p className="muted">
        合计 <strong>{totals.draws.toLocaleString('en-US')}</strong> 期开奖记录，
        总销量约 <strong>{(totals.sales / 100 / 1e8).toFixed(2)} 亿元</strong>。
        数据从 2003 年至 2026-08-10。
      </p>

      <div className="cards">
        {rows.map(({ meta, summary }) => (
          <a key={meta.code} href={`/game/${meta.code}`} style={{ color: 'inherit' }}>
            <div className="card">
              <h3>
                <span>{meta.name}</span>
                <span className="code">{meta.code}</span>
              </h3>
              <div className="stat"><span className="label">期数</span><span className="value">{summary?.count?.toLocaleString('en-US') ?? '—'}</span></div>
              <div className="stat"><span className="label">最早</span><span className="value">{summary?.first_date ?? '—'}</span></div>
              <div className="stat"><span className="label">最新</span><span className="value">{summary?.last_date ?? '—'}</span></div>
              <div className="stat"><span className="label">总销量</span><span className="value">{fmtYuan(summary?.total_sales ?? null)}</span></div>
              <div className="stat"><span className="label">平均销量</span><span className="value">{fmtYuan(summary?.avg_sales ?? null)}</span></div>
            </div>
          </a>
        ))}
      </div>
    </>
  );
}
