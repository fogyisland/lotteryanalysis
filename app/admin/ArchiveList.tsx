// app/admin/ArchiveList.tsx
import type { ArchiveFile } from '../lib/archive';

function fmtSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtTime(iso: string): string {
  // 截到分钟：YYYY-MM-DDTHH:MM:SS.sssZ → YYYY-MM-DD HH:MM
  return iso.slice(0, 16).replace('T', ' ');
}

function shortName(name: string): string {
  if (name.length <= 32) return name;
  return `${name.slice(0, 16)}…${name.slice(-12)}`;
}

export function ArchiveList({ files, limit }: { files: ArchiveFile[]; limit: number }) {
  if (files.length === 0) {
    return <p className="muted">尚无存档</p>;
  }
  const shown = files.slice(0, limit);
  const remaining = files.length - shown.length;
  return (
    <div className="archive-list">
      <h4 className="detail-subtitle">原始存档（前 {limit} 条）</h4>
      <table className="draws draws-compact">
        <thead>
          <tr><th>文件</th><th className="num" style={{ width: 80 }}>大小</th><th style={{ width: 140 }}>修改时间</th></tr>
        </thead>
        <tbody>
          {shown.map((f) => (
            <tr key={f.name}>
              <td><code>{shortName(f.name)}</code></td>
              <td className="num">{fmtSize(f.size)}</td>
              <td>{fmtTime(f.mtime)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {remaining > 0 && <p className="muted list-note">共 {files.length} 条</p>}
    </div>
  );
}
