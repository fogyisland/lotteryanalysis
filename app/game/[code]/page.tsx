import { notFound } from 'next/navigation';
import { getGameMeta } from '../../lib/games';
import { gameSummary, recentDraws, type DrawRow } from '../../lib/db';
import Numbers from './Numbers';

function fmtYuan(cents: number | null): string {
  if (cents === null) return '—';
  return `${(cents / 100).toLocaleString('en-US')} 元`;
}

export default async function GamePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  const summary = await gameSummary(code);
  if (!meta || !summary) notFound();

  const draws = await recentDraws(code, 50);

  return (
    <>
      <h2>
        {meta.name} <span className="muted">/ {meta.code}</span>
      </h2>

      <div className="cards" style={{ marginBottom: 24 }}>
        <div className="card">
          <div className="stat"><span className="label">期数</span><span className="value">{summary.count.toLocaleString('en-US')}</span></div>
          <div className="stat"><span className="label">范围</span><span className="value">{summary.first_date} → {summary.last_date}</span></div>
          <div className="stat"><span className="label">总销量</span><span className="value">{fmtYuan(summary.total_sales)}</span></div>
          <div className="stat"><span className="label">平均销量</span><span className="value">{fmtYuan(summary.avg_sales)}</span></div>
        </div>
        <div className="card">
          <div className="muted" style={{ marginBottom: 8 }}>查看</div>
          <a href={`/game/${code}/trend`}>销量/奖池走势</a>
          {' · '}
          <a href={`/game/${code}/numbers`}>号码冷热分析</a>
        </div>
      </div>

      <h2>最近 50 期</h2>
      {draws.length === 0 ? (
        <div className="empty">暂无数据</div>
      ) : (
        <table className="draws">
          <thead>
            <tr>
              <th>期号</th>
              <th>开奖日期</th>
              <th>号码</th>
              <th>销量</th>
              <th>奖池</th>
            </tr>
          </thead>
          <tbody>
            {draws.map((d) => (
              <DrawTableRow key={d.issue} draw={d} hasSpecial={meta.hasSpecial} />
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function DrawTableRow({ draw, hasSpecial }: { draw: DrawRow; hasSpecial: boolean }) {
  const main: string[] = JSON.parse(draw.numbers_main);
  const special: string[] = JSON.parse(draw.numbers_special);
  return (
    <tr>
      <td><span className="muted">{draw.issue}</span></td>
      <td>{draw.draw_date}</td>
      <td><Numbers main={main} special={special} hasSpecial={hasSpecial} /></td>
      <td>{fmtYuan(draw.sales_amount)}</td>
      <td>{fmtYuan(draw.pool_amount)}</td>
    </tr>
  );
}
