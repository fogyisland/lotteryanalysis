import Link from 'next/link';
import { pool } from '../../../../src/lib/db/client';
import { inspectDatabaseSchema, type DatabaseInspection } from '../../../../src/lib/db/inspect';
import { queryDatabaseInfo, type DatabaseInfo } from '../../../lib/admin-data';
import { AnalyzeTableButton, RepairSchemaButton } from './DatabaseActions';

export const dynamic = 'force-dynamic';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export default async function DatabasePage() {
  let dbOk = true;
  let dbError: string | null = null;
  let info: DatabaseInfo = { version: '—', schemaName: '—' };
  let inspection: DatabaseInspection | null = null;

  try {
    [info, inspection] = await Promise.all([
      queryDatabaseInfo(pool),
      inspectDatabaseSchema(pool),
    ]);
  } catch (err) {
    dbOk = false;
    dbError = err instanceof Error ? err.message : String(err);
  }

  const schemaState = inspection?.schemaStatus.state;
  const needsAttention = !inspection || !inspection.isFullyUpToDate;
  const presentExpectedTables = inspection
    ? inspection.expectedTablesCount - inspection.missingTables.length
    : 0;
  const presentExpectedIndexes = inspection
    ? inspection.expectedIndexesCount - inspection.missingIndexes.length
    : 0;

  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">数据库管理</h1>
          <p className="page-lede">
            实时核验 MySQL 表结构、迁移列、索引完整性与空间占用，支持一键幂等补齐结构与刷新表统计。
          </p>
        </div>
        <span className={`admin-badge ${dbOk && !needsAttention ? 'live' : 'error'}`}>
          {!dbOk
            ? '连接异常'
            : inspection?.isFullyUpToDate
              ? '架构已是最新 ✓'
              : '结构待核验/补齐'}
        </span>
      </header>

      {dbError && (
        <p className="collect-error" role="alert">数据库连接失败：{dbError}</p>
      )}

      {inspection && (
        <>
          <div className="metric-grid admin-metrics" aria-label="数据库概览">
            <div className="metric-card">
              <span className="metric-label">MySQL 实例</span>
              <strong className="metric-value metric-value-sm">{info.version}</strong>
              <span className="metric-note">当前库：{info.schemaName}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">结构核验</span>
              <strong className="metric-value metric-value-sm">
                {presentExpectedTables}/{inspection.expectedTablesCount} 表 · {presentExpectedIndexes}/{inspection.expectedIndexesCount} 索引
              </strong>
              <span className="metric-note">
                {inspection.isSchemaComplete ? '所有表、迁移列与索引均就绪' : '检测到缺失项，请执行补齐'}
              </span>
            </div>
            <div className="metric-card">
              <span className="metric-label">版本标记</span>
              <strong className="metric-value metric-value-sm">
                {inspection.schemaStatus.dbVersion ?? '未记录'}
              </strong>
              <span className="metric-note">
                程序期望 {inspection.schemaStatus.appVersion}（
                {schemaState === 'up-to-date'
                  ? '一致'
                  : schemaState === 'behind'
                    ? '落后'
                    : schemaState === 'ahead'
                      ? '领先'
                      : '未记录'}）
              </span>
            </div>
            <div className="metric-card">
              <span className="metric-label">总占用空间</span>
              <strong className="metric-value metric-value-sm">{formatBytes(inspection.totalBytes)}</strong>
              <span className="metric-note">
                数据 {formatBytes(inspection.totalDataBytes)} · 索引 {formatBytes(inspection.totalIndexBytes)}
              </span>
            </div>
          </div>

          <div className="system-grid">
            <article className="system-card">
              <h3>结构一致性核验</h3>
              <dl className="system-list">
                <div>
                  <dt>缺失数据表</dt>
                  <dd>{inspection.missingTables.length === 0 ? '无 ✓' : inspection.missingTables.join('、')}</dd>
                </div>
                <div>
                  <dt>缺失迁移列</dt>
                  <dd>
                    {inspection.missingColumns.length === 0
                      ? '无 ✓'
                      : inspection.missingColumns.map((c) => `${c.table}.${c.column}`).join('、')}
                  </dd>
                </div>
                <div>
                  <dt>缺失索引</dt>
                  <dd>
                    {inspection.missingIndexes.length === 0
                      ? '无 ✓'
                      : inspection.missingIndexes.map((i) => `${i.table}.${i.name}`).join('、')}
                  </dd>
                </div>
                <div>
                  <dt>已应用版本历史</dt>
                  <dd>{inspection.schemaStatus.applied.join('、') || '—'}</dd>
                </div>
              </dl>
              <div style={{ marginTop: 12, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <RepairSchemaButton needsAttention={needsAttention} />
                <Link className="btn" href="/admin/backup">备份与迁移</Link>
              </div>
            </article>
          </div>

          <div className="section-heading">
            <div>
              <h2>数据表明细（{inspection.tables.length} 张）</h2>
              <p>行数与空间来自 INFORMATION_SCHEMA.TABLES（InnoDB 行数为估算值，可通过「更新统计」刷新）。</p>
            </div>
          </div>

          <div className="table-wrap">
            <table className="draws">
              <thead>
                <tr>
                  <th>表名</th>
                  <th>归属</th>
                  <th>引擎</th>
                  <th className="num">估计行数</th>
                  <th className="num">数据大小</th>
                  <th className="num">索引大小</th>
                  <th className="num">总计</th>
                  <th>排序规则</th>
                  <th>维护</th>
                </tr>
              </thead>
              <tbody>
                {inspection.tables.map((t) => (
                  <tr key={t.name}>
                    <td><code>{t.name}</code></td>
                    <td>{t.expected ? '核心表' : '附加表'}</td>
                    <td>{t.engine}</td>
                    <td className="num">{t.rows.toLocaleString('zh-CN')}</td>
                    <td className="num">{formatBytes(t.dataBytes)}</td>
                    <td className="num">{formatBytes(t.indexBytes)}</td>
                    <td className="num">{formatBytes(t.totalBytes)}</td>
                    <td><code>{t.collation}</code></td>
                    <td>
                      {t.expected ? <AnalyzeTableButton tableName={t.name} /> : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
