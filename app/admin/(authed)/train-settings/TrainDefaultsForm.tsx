'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { saveTrainSettingsAction } from '../train/actions';
import { SESSION_EXPIRED_LABEL } from '../../error-labels';
import {
  MAX_BATCH_SIZE, MAX_EPOCHS, MIN_BATCH_SIZE, MIN_EPOCHS,
} from '../../../../src/lib/train/args';

const ERROR_LABELS: Record<string, string> = {
  no_session: SESSION_EXPIRED_LABEL,
  forbidden: '只有管理员可以修改训练设置。',
  invalid_epochs: `训练轮数必须是 ${MIN_EPOCHS}–${MAX_EPOCHS} 的整数。`,
  invalid_params: `批大小必须是 ${MIN_BATCH_SIZE}–${MAX_BATCH_SIZE} 的整数。`,
  unknown: '保存失败，请查看服务器日志。',
};

/**
 * 训练参数默认值。
 *
 * 为什么要有这个表单：以前轮数是训练页里的局部 state —— 刷新一次就回到 100，
 * 想用 30 轮每次都要重填；而且「默认参数」根本没有落脚的地方。
 * 现在默认值落在 settings 里，训练页打开就是这个值。
 */
export function TrainDefaultsForm({
  defaultEpochs,
  defaultBatchSize,
}: {
  defaultEpochs: number;
  defaultBatchSize: number;
}) {
  const router = useRouter();
  const [epochs, setEpochs] = useState(String(defaultEpochs));
  const [batchSize, setBatchSize] = useState(String(defaultBatchSize));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const onSave = async (): Promise<void> => {
    if (pending) return;
    const epochsValue = Number(epochs);
    const batchValue = Number(batchSize);
    if (!Number.isInteger(epochsValue) || epochsValue < MIN_EPOCHS || epochsValue > MAX_EPOCHS) {
      setError(`训练轮数必须是 ${MIN_EPOCHS}–${MAX_EPOCHS} 的整数。`);
      return;
    }
    if (!Number.isInteger(batchValue) || batchValue < MIN_BATCH_SIZE || batchValue > MAX_BATCH_SIZE) {
      setError(`批大小必须是 ${MIN_BATCH_SIZE}–${MAX_BATCH_SIZE} 的整数。`);
      return;
    }
    setError(null);
    setNotice(null);
    setPending(true);
    try {
      const result = await saveTrainSettingsAction({
        defaultEpochs: epochsValue,
        defaultBatchSize: batchValue,
      });
      if (result.ok) {
        setNotice('已保存。训练页的「训练轮数」默认就是这个值。');
        router.refresh();
      } else {
        setError(ERROR_LABELS[result.error] ?? ERROR_LABELS.unknown!);
      }
    } catch (requestError) {
      setError(`请求失败：${requestError instanceof Error ? requestError.message : String(requestError)}`);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="train-defaults">
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-notice" role="status">{notice}</p>}
      <div className="settings-inline-form train-defaults-fields">
        <label className="admin-filter-field">
          <span>默认训练轮数</span>
          <input
            type="number"
            min={MIN_EPOCHS}
            max={MAX_EPOCHS}
            value={epochs}
            onChange={(event) => setEpochs(event.target.value)}
          />
          <small className="field-hint">
            纯 JS 后端约 1 分钟/轮；装了原生后端约为三分之一。
          </small>
        </label>
        <label className="admin-filter-field">
          <span>默认批大小</span>
          <input
            type="number"
            min={MIN_BATCH_SIZE}
            max={MAX_BATCH_SIZE}
            value={batchSize}
            onChange={(event) => setBatchSize(event.target.value)}
          />
          <small className="field-hint">越大越吃内存，32 是稳妥值。</small>
        </label>
        <button type="button" className="btn" onClick={() => { void onSave(); }} disabled={pending}>
          {pending ? '保存中…' : '保存默认值'}
        </button>
      </div>
    </div>
  );
}
