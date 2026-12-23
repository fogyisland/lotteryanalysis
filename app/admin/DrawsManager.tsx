'use client';

import { Fragment, useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AdminDrawRow } from '../lib/admin-data';
import { deleteDrawAction, deleteDrawsAction, updateDrawAction } from './(authed)/data/actions';
import { SHARED_ERROR_LABELS } from './error-labels';

interface GameOption {
  code: string;
  name: string;
}

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  not_found: '该期记录不存在或已被删除',
  invalid_target: '缺少彩种或期号',
  invalid_payload: '填写的日期或号码不合法',
  delete_failed: '删除失败，请稍后重试',
};

function parseNumbers(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function drawKey(draw: AdminDrawRow): string {
  return `${draw.game_code}/${draw.issue}`;
}

function buildHref(query: Record<string, string>, patch: Record<string, string | number | null>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === '') params.delete(key);
    else params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `/admin/data?${search}` : '/admin/data';
}

export function DrawsManager({
  draws,
  games,
  total,
  page,
  pageSize,
  query,
  legacyBoundaries = [],
}: {
  draws: AdminDrawRow[];
  games: GameOption[];
  total: number;
  page: number;
  pageSize: number;
  query: Record<string, string>;
  /** 有遗留分片的彩种及其边界（用于给行加「旧」标记）。 */
  legacyBoundaries?: Array<{ code: string; legacyBefore: string }>;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // 翻页 / 换筛选后 draws 变了：清空旧页的选择，避免「选中数」与实际提交不一致
  useEffect(() => {
    setSelected(new Set());
  }, [draws]);

  const gameName = useMemo(() => new Map(games.map((game) => [game.code, game.name])), [games]);
  const legacyBefore = useMemo(
    () => new Map(legacyBoundaries.map((b) => [b.code, b.legacyBefore])),
    [legacyBoundaries],
  );
  const isLegacy = useCallback(
    (draw: AdminDrawRow): boolean => {
      const boundary = legacyBefore.get(draw.game_code);
      return boundary !== undefined && draw.draw_date < boundary;
    },
    [legacyBefore],
  );
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const allSelected = draws.length > 0 && draws.every((draw) => selected.has(drawKey(draw)));

  const exportHref = useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value) params.set(key, value);
    }
    const search = params.toString();
    return search ? `/api/admin/data/export?${search}` : '/api/admin/data/export';
  }, [query]);

  const toggleOne = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(draws.map(drawKey)));
  };

  const selectedTargets = useMemo(
    () => draws.filter((draw) => selected.has(drawKey(draw))),
    [draws, selected],
  );

  const onBatchDelete = () => {
    if (selectedTargets.length === 0) return;
    if (!confirm(`确认删除选中的 ${selectedTargets.length} 期开奖？关联的奖级与中奖地区会一并删除，且无法撤销。`)) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await deleteDrawsAction(
          selectedTargets.map((draw) => ({ gameCode: draw.game_code, issue: draw.issue })),
        );
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setSelected(new Set());
        setNotice(`已删除 ${result.deleted} 期开奖记录`);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onDelete = (draw: AdminDrawRow) => {
    if (!confirm(`确认删除 ${draw.game_code} 第 ${draw.issue} 期？关联的奖级与中奖地区记录会一并删除。`)) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await deleteDrawAction(draw.game_code, draw.issue);
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(`已删除 ${draw.game_code} 第 ${draw.issue} 期`);
        setSelected((prev) => {
          const next = new Set(prev);
          next.delete(drawKey(draw));
          return next;
        });
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <>
      {error && <p className="collect-error" role="alert">{error}</p>}
      {notice && <p className="save-success" role="status">{notice}</p>}

      <div className="admin-list-toolbar">
        <span className="admin-list-count">
          共 <strong>{total.toLocaleString('zh-CN')}</strong> 条 · 第 {page} / {totalPages} 页
        </span>
        <div className="admin-list-actions">
          <button
            type="button"
            className="btn btn-collect btn-danger"
            onClick={onBatchDelete}
            disabled={isPending || selectedTargets.length === 0}
          >
            {isPending ? '处理中…' : `批量删除${selectedTargets.length > 0 ? `（${selectedTargets.length}）` : ''}`}
          </button>
          <a className="btn" href={exportHref} download>
            导出当前筛选 CSV
          </a>
        </div>
      </div>

      {draws.length === 0 ? (
        <div className="empty">
          <strong className="empty-title">没有匹配的开奖记录</strong>
          <span className="empty-text">
            {query.game || query.issue || query.from || query.to
              ? '换一个筛选条件试试。'
              : '先到采集控制启动一次采集，或在备份页导入历史数据。'}
          </span>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="draws admin-draws-table table-cards">
              <thead>
                <tr>
                  <th className="admin-select-cell">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="全选当前页"
                    />
                  </th>
                  <th>彩种</th>
                  <th>期号</th>
                  <th>开奖日期</th>
                  <th>号码</th>
                  <th>采集时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {draws.map((draw) => {
                  const key = drawKey(draw);
                  const main = parseNumbers(draw.numbers_main);
                  const special = parseNumbers(draw.numbers_special);
                  const isEditing = editingKey === key;
                  return (
                    <Fragment key={key}>
                      <tr className={selected.has(key) ? 'is-selected' : undefined}>
                        <td className="admin-select-cell" data-label="选择">
                          <input
                            type="checkbox"
                            checked={selected.has(key)}
                            onChange={() => toggleOne(key)}
                            aria-label={`选择 ${key}`}
                          />
                        </td>
                        <td data-label="彩种">
                          <strong>{gameName.get(draw.game_code) ?? draw.game_code}</strong>
                          <span className="game-code">{draw.game_code}</span>
                          {isLegacy(draw) && (
                            <span className="admin-badge" title="历史遗留分片：不参与统计与模型训练">
                              旧
                            </span>
                          )}
                        </td>
                        <td data-label="期号"><code>{draw.issue}</code></td>
                        <td data-label="开奖日期">{draw.draw_date}</td>
                        <td data-label="号码">
                          <span className="draw-number-balls">
                            {main.map((number, index) => (
                              <span key={`m-${index}-${number}`} className="ball">{number}</span>
                            ))}
                            {special.map((number, index) => (
                              <span key={`s-${index}-${number}`} className="ball special">{number}</span>
                            ))}
                          </span>
                        </td>
                        <td data-label="采集时间">{formatDateTime(draw.fetched_at)}</td>
                        <td data-label="操作">
                          <span className="row-actions">
                            <button
                              type="button"
                              className="btn btn-collect"
                              onClick={() => setEditingKey(isEditing ? null : key)}
                            >
                              {isEditing ? '收起' : '编辑'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-collect btn-danger"
                              onClick={() => onDelete(draw)}
                              disabled={isPending}
                            >
                              删除
                            </button>
                          </span>
                        </td>
                      </tr>
                      {isEditing && (
                        <tr className="admin-draw-edit-row">
                          <td colSpan={7}>
                            <DrawEditForm
                              draw={draw}
                              onCancel={() => setEditingKey(null)}
                              onSaved={(message) => {
                                setEditingKey(null);
                                setNotice(message);
                                router.refresh();
                              }}
                              onError={(message) => setError(message)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <nav className="admin-pagination" aria-label="开奖记录分页">
              {page <= 1 ? (
                <span className="btn is-disabled" aria-disabled="true">上一页</span>
              ) : (
                <Link className="btn" href={buildHref(query, { page: page - 1 })}>上一页</Link>
              )}
              <span className="admin-pagination-info">第 {page} / {totalPages} 页</span>
              {page >= totalPages ? (
                <span className="btn is-disabled" aria-disabled="true">下一页</span>
              ) : (
                <Link className="btn" href={buildHref(query, { page: page + 1 })}>下一页</Link>
              )}
            </nav>
          )}

          <p className="admin-danger-note">
            <span aria-hidden="true">⚠</span>
            删除开奖记录不可撤销，且会同时删除该期的奖级与中奖地区数据。大批量修复建议使用「备份与迁移」重新导入。
          </p>
        </>
      )}
    </>
  );
}

function DrawEditForm({
  draw,
  onCancel,
  onSaved,
  onError,
}: {
  draw: AdminDrawRow;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [drawDate, setDrawDate] = useState(draw.draw_date);
  const [main, setMain] = useState(parseNumbers(draw.numbers_main).join(' '));
  const [special, setSpecial] = useState(parseNumbers(draw.numbers_special).join(' '));
  const [sales, setSales] = useState(draw.sales_amount === null ? '' : String(draw.sales_amount));
  const [pool, setPool] = useState(draw.pool_amount === null ? '' : String(draw.pool_amount));
  const [isPending, startTransition] = useTransition();

  const onSubmit = () => {
    startTransition(async () => {
      try {
        const result = await updateDrawAction(draw.game_code, draw.issue, {
          drawDate,
          numbersMain: main,
          numbersSpecial: special,
          salesAmount: sales,
          poolAmount: pool,
        });
        if (!result.ok) {
          onError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        onSaved(`已保存 ${draw.game_code} 第 ${draw.issue} 期`);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        onError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <div className="admin-draw-edit-form">
      <p className="admin-draw-edit-title">
        编辑 <strong>{draw.game_code}</strong> 第 <code>{draw.issue}</code> 期
      </p>
      <div className="settings-grid-3">
        <label className="admin-filter-field">
          <span>开奖日期</span>
          <input type="date" value={drawDate} onChange={(event) => setDrawDate(event.target.value)} />
        </label>
        <label className="admin-filter-field">
          <span>主号码（空格分隔）</span>
          <input type="text" value={main} onChange={(event) => setMain(event.target.value)} />
        </label>
        <label className="admin-filter-field">
          <span>特殊号码（可空）</span>
          <input type="text" value={special} onChange={(event) => setSpecial(event.target.value)} />
        </label>
        <label className="admin-filter-field">
          <span>销售额</span>
          <input type="number" min={0} value={sales} onChange={(event) => setSales(event.target.value)} />
        </label>
        <label className="admin-filter-field">
          <span>奖池</span>
          <input type="number" min={0} value={pool} onChange={(event) => setPool(event.target.value)} />
        </label>
      </div>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={onSubmit} disabled={isPending}>
          {isPending ? '保存中…' : '保存修改'}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={isPending}>取消</button>
      </div>
    </div>
  );
}
