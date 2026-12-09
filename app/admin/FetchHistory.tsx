// app/admin/FetchHistory.tsx
function fmtTime(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

export function FetchHistory({ entries }: { entries: { fetched_at: string; issues: number }[] }) {
  if (entries.length === 0) {
    return <p className="muted">尚无采集记录</p>;
  }
  return (
    <div className="fetch-history">
      <h4 className="detail-subtitle">最近 {entries.length} 次采集</h4>
      <table className="draws draws-compact">
        <thead>
          <tr><th>采集时间</th><th className="num" style={{ width: 100 }}>写入期数</th></tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.fetched_at}>
              <td>{fmtTime(e.fetched_at)}</td>
              <td className="num">{e.issues.toLocaleString('en-US')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
