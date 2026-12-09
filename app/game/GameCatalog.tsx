'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { GameCategory, GameMeta } from '../lib/games';
import type { DrawSummary } from '../lib/db';

interface CatalogItem {
  meta: GameMeta;
  summary: DrawSummary | undefined;
}

function formatDate(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : '等待采集';
}

export function GameCatalog({ items }: { items: CatalogItem[] }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'全部' | GameCategory>('全部');

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return items.filter(({ meta }) => {
      const matchesCategory = category === '全部' || meta.category === category;
      const matchesQuery = !q
        || meta.name.toLocaleLowerCase().includes(q)
        || meta.code.toLocaleLowerCase().includes(q)
        || meta.category.includes(q);
      return matchesCategory && matchesQuery;
    });
  }, [items, query, category]);

  const groups = useMemo(() => {
    const result: Array<{ category: GameCategory; items: CatalogItem[] }> = [
      { category: '福彩', items: [] },
      { category: '体彩', items: [] },
    ];
    for (const item of filtered) {
      const group = result.find((g) => g.category === item.meta.category);
      if (group) group.items.push(item);
    }
    return result.filter((g) => g.items.length > 0);
  }, [filtered]);

  const fCount = items.filter((i) => i.meta.category === '福彩').length;
  const tCount = items.filter((i) => i.meta.category === '体彩').length;

  return (
    <>
      <div className="game-catalog-tools">
        <label className="sr-only" htmlFor="game-search">搜索彩种</label>
        <input
          id="game-search"
          className="game-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索彩种名称、代码或机构"
        />
        <div className="category-filter" role="group" aria-label="按发行机构筛选">
          {(['全部', '福彩', '体彩'] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={category === c ? 'active' : ''}
              onClick={() => setCategory(c)}
              aria-pressed={category === c}
            >
              {c}{c === '福彩' ? ` ${fCount}` : c === '体彩' ? ` ${tCount}` : ''}
            </button>
          ))}
        </div>
        <span className="muted" aria-live="polite">
          {query || category !== '全部' ? `找到 ${filtered.length} 个彩种` : `全部 ${items.length} 个彩种`}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="empty" role="status">没有找到匹配的彩种，请换个名称或代码试试。</div>
      ) : (
        groups.map((group) => (
          <section key={group.category} className="game-group">
            <div className="section-heading">
              <div>
                <h2>
                  {group.category}
                  <span className={`category-badge category-${group.category === '福彩' ? 'welfare' : 'sports'}`}>
                    {group.category === '福彩' ? '中国福利彩票' : '中国体育彩票'}
                  </span>
                </h2>
                <p>{group.items.length} 个彩种 · {group.category === '福彩' ? '中彩网 / 福彩官网数据' : '体彩官方数据'}</p>
              </div>
            </div>
            <div className="game-catalog-grid">
              {group.items.map(({ meta, summary }) => (
                <Link key={meta.code} href={`/app/games/${meta.code}`} className="game-card">
                  <div className="game-card-top">
                    <div>
                      <h3 className="game-card-name">{meta.name}</h3>
                      <span className="game-card-code">{meta.code.toUpperCase()}</span>
                    </div>
                    <span className={`game-card-category category-${meta.category === '福彩' ? 'welfare' : 'sports'}`}>
                      {meta.category}
                    </span>
                  </div>
                  <div className="game-card-count">
                    <strong>{summary?.count?.toLocaleString('zh-CN') ?? '0'}</strong>
                    <span>期历史开奖</span>
                  </div>
                  <div className="game-card-footer">
                    <span>{summary?.last_date ? `最近开奖 ${formatDate(summary.last_date)}` : '暂无开奖数据'}</span>
                    <span>{meta.mainCount} 个主号</span>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ))
      )}
    </>
  );
}
