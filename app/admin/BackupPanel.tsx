'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';

interface ImportSummary {
  totalDraws: number;
  importedDraws: number;
  skippedExisting: number;
  skippedDuplicate: number;
  importedPrizeTiers: number;
  importedWinnerRegions: number;
  games: string[];
  exportedAt: string;
}

interface ImportResponse {
  ok: boolean;
  summary?: ImportSummary;
  error?: string;
  message?: string;
  maxBytes?: number;
}

const ERROR_LABELS: Record<string, string> = {
  forbidden: '当前账号无权执行备份操作',
  invalid_body: '请求内容无法解析',
  missing_file: '请选择一个 ZIP 或 JSON 文件',
  empty_file: '文件为空',
  file_too_large: '文件超过 64MB 上限',
  invalid_backup: '备份文件内容不合法',
  import_failed: '导入失败，请稍后重试',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCount(value: number): string {
  return value.toLocaleString('zh-CN');
}

export function BackupPanel() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pickFile = (next: File | null) => {
    setFile(next);
    setResult(null);
    setError(null);
  };

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    pickFile(event.target.files?.[0] ?? null);
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDragging(false);
    pickFile(event.dataTransfer.files?.[0] ?? null);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || isImporting) return;

    setIsImporting(true);
    setError(null);
    setResult(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/backup/import', { method: 'POST', body: formData, cache: 'no-store' });
      const body = (await res.json()) as ImportResponse;

      if (!res.ok || !body.ok || !body.summary) {
        setError(body.message ?? ERROR_LABELS[body.error ?? ''] ?? '导入失败');
        return;
      }

      setResult(body.summary);
      pickFile(null);
      if (inputRef.current) inputRef.current.value = '';
      router.refresh();
    } catch {
      setError('网络请求失败，请检查连接后重试');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <section className="backup-grid" aria-label="数据备份与恢复">
      <article className="backup-card">
        <div className="backup-card-head">
          <span className="backup-icon" aria-hidden="true">⇩</span>
          <div>
            <h3>导出 ZIP 备份</h3>
            <p>打包全部彩种的开奖、奖级与中奖地区记录，可在其他部署中直接导入。</p>
          </div>
        </div>
        <ul className="backup-facts">
          <li>包含 games / draws / prize_tiers / winner_regions 四张表</li>
          <li>文件名带导出时间，便于归档</li>
          <li>下载过程不会修改当前数据库</li>
        </ul>
        <a className="btn backup-export-btn" href="/api/backup/export" download>
          下载 ZIP 备份
        </a>
      </article>

      <article className="backup-card">
        <div className="backup-card-head">
          <span className="backup-icon" aria-hidden="true">⇧</span>
          <div>
            <h3>导入历史数据</h3>
            <p>上传其他部署导出的 ZIP，本页只补齐缺失期号，已有的开奖记录保持不变。</p>
          </div>
        </div>

        <form className="backup-import-form" onSubmit={onSubmit}>
          <label
            className={`drop-zone ${isDragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
            onDragOver={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDrop}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".zip,.json,application/zip,application/json"
              onChange={onInputChange}
            />
            <span className="drop-zone-title">
              {file ? file.name : '选择或拖入 ZIP / JSON 文件'}
            </span>
            <span className="drop-zone-hint">
              {file ? `${formatBytes(file.size)} · 点击可重新选择` : '支持本页导出的 ZIP；也兼容纯 JSON 备份'}
            </span>
          </label>

          <button type="submit" className="btn backup-export-btn" disabled={!file || isImporting}>
            {isImporting ? (<><span className="spinner" aria-hidden="true" />正在导入…</>) : '开始导入'}
          </button>
        </form>

        {error && (
          <div className="collect-error" role="alert">
            {error}
          </div>
        )}

        {result && (
          <div className="import-result" role="status">
            <div className="import-result-head">
              <span className="admin-badge live">导入完成</span>
              <span className="muted">备份导出于 {new Date(result.exportedAt).toLocaleString('zh-CN', { hour12: false })}</span>
            </div>
            <div className="import-result-grid">
              <div>
                <span>新增期号</span>
                <strong>{formatCount(result.importedDraws)}</strong>
              </div>
              <div>
                <span>已存在跳过</span>
                <strong>{formatCount(result.skippedExisting)}</strong>
              </div>
              <div>
                <span>包内重复</span>
                <strong>{formatCount(result.skippedDuplicate)}</strong>
              </div>
              <div>
                <span>奖级记录</span>
                <strong>{formatCount(result.importedPrizeTiers)}</strong>
              </div>
              <div>
                <span>中奖地区</span>
                <strong>{formatCount(result.importedWinnerRegions)}</strong>
              </div>
            </div>
            {result.games.length > 0 && (
              <p className="import-result-games">涉及彩种：{result.games.join(' / ')}</p>
            )}
          </div>
        )}
      </article>
    </section>
  );
}
