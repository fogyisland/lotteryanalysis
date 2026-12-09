'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';

interface ImportedModel {
  gameCode: string;
  modelBytes: number;
  weightsBytes: number;
}

interface ImportResponse {
  ok: boolean;
  model?: ImportedModel;
  error?: string;
  message?: string;
}

const ERROR_LABELS: Record<string, string> = {
  forbidden: '当前账号无权执行模型导入',
  invalid_body: '请求内容无法解析',
  missing_file: '请选择一个 ZIP 模型包',
  empty_file: '模型包为空',
  file_too_large: '模型包超过 32MB 上限',
  invalid_zip: '模型包不是有效的 ZIP 文件',
  missing_model: '模型包内缺少 <彩种>-model.json',
  missing_weights: '模型包内缺少 <彩种>-weights.bin',
  unknown_game: '模型包中的彩种不受支持',
  invalid_model_json: 'model.json 内容不合法',
  weights_size_mismatch: '权重大小与 model.json 记录不一致',
  install_failed: '写入模型文件失败，请检查服务器磁盘与权限',
  job_running: '该彩种正在训练，请等待训练结束后再导入',
  import_failed: '导入失败，请稍后重试',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * 本地训练产物的上传入口。
 *
 * 本地面板/命令行训练完成后得到 `<彩种>-model.json` 与 `<彩种>-weights.bin`，
 * 用 `npm run model:bundle -- <彩种>` 打包成 ZIP，在服务器上上传即可替换模型，
 * 不需要把整库数据搬到服务器，也不需要重启进程。
 */
export function ModelImportPanel() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportedModel | null>(null);

  const pickFile = (next: File | null): void => {
    setError(null);
    setResult(null);
    if (!next) {
      setFile(null);
      return;
    }
    if (!next.name.toLowerCase().endsWith('.zip')) {
      setFile(null);
      setError('只支持 .zip 模型包，请用 npm run model:bundle 打包训练产物');
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    setFile(next);
  };

  const onInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    pickFile(event.target.files?.[0] ?? null);
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setIsDragging(false);
    pickFile(event.dataTransfer.files?.[0] ?? null);
  };

  const onSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!file || isImporting) return;

    setIsImporting(true);
    setError(null);
    setResult(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const response = await fetch('/api/models/import', {
        method: 'POST',
        body: formData,
        cache: 'no-store',
      });
      const body = (await response.json()) as ImportResponse;

      if (!response.ok || !body.ok || !body.model) {
        setError(body.message ?? ERROR_LABELS[body.error ?? ''] ?? '导入失败');
        return;
      }

      setResult(body.model);
      setFile(null);
      if (inputRef.current) inputRef.current.value = '';
      router.refresh();
    } catch {
      setError('网络请求失败，请检查连接后重试');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <section className="backup-grid" aria-label="模型导出与导入">
      <article className="backup-card">
        <div className="backup-card-head">
          <span className="backup-icon" aria-hidden="true">⇧</span>
          <div>
            <h3>导入本地训练的模型</h3>
            <p>
              上传本机训练产物 ZIP，校验通过后原子替换 <code>data/models/</code> 下的模型文件。
              下一次预测请求即会加载新模型，无需重启服务。
            </p>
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
              accept=".zip,application/zip"
              onChange={onInputChange}
            />
            <span className="drop-zone-title">
              {file ? file.name : '选择或拖入模型 ZIP'}
            </span>
            <span className="drop-zone-hint">
              {file ? `${formatBytes(file.size)} · 点击可重新选择` : '本机执行 npm run model:bundle -- ssq 生成'}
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
              <span className="muted">{result.gameCode} 模型已生效</span>
            </div>
            <div className="import-result-grid">
              <div>
                <span>model.json</span>
                <strong>{formatBytes(result.modelBytes)}</strong>
              </div>
              <div>
                <span>weights.bin</span>
                <strong>{formatBytes(result.weightsBytes)}</strong>
              </div>
            </div>
            <p className="import-result-games">下一次预测会使用新模型；训练中的彩种不允许导入。</p>
          </div>
        )}
      </article>

      <article className="backup-card">
        <div className="backup-card-head">
          <span className="backup-icon" aria-hidden="true">⇩</span>
          <div>
            <h3>导出当前模型</h3>
            <p>
              点击上方每个彩种卡片里的「下载模型」，可得到带 <code>model-info.json</code> 的 ZIP，
              用于备份或在另一台服务器导入。
            </p>
          </div>
        </div>
        <ul className="backup-facts">
          <li>ZIP 内含 <code>&lt;彩种&gt;-model.json</code>、<code>&lt;彩种&gt;-weights.bin</code> 与模型信息</li>
          <li>导入时会校验权重文件字节数与 manifest 是否一致</li>
          <li>模型训练与导入只写 <code>data/models/</code>，不改动数据库</li>
        </ul>
      </article>
    </section>
  );
}
