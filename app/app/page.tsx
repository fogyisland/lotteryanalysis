import Link from 'next/link';
import { GAMES } from '@/app/lib/games';
import { gameSummaries } from '@/app/lib/db';
import styles from './workbench.module.css';

export const dynamic = 'force-dynamic';

export default async function AppHome({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const { notice } = await searchParams;
  const summaries = await gameSummaries();
  const rows = GAMES.map((meta) => ({ meta, count: summaries.get(meta.code)?.count ?? 0 }));
  const totalDraws = rows.reduce((total, { count }) => total + count, 0);
  const covered = rows.filter(({ count }) => count > 0).length;

  return (
    <div className={styles.workbench}>
      {notice === 'admin_only' && (
        <div className="notice-card warn" role="alert">
          <strong>无权访问后台管理</strong>
          <p>后台仅限管理员，你仍可使用个人空间的全部数据功能。</p>
        </div>
      )}

      <header className={styles.hero}>
        <div>
          <span className="eyebrow">个人空间 / 开奖数据</span>
          <h1 className="page-title">数据工作台</h1>
          <p className="page-lede">从你关注的彩种开始，查开奖、看号码走势，或对比模型的历史表现。</p>
        </div>
        <dl className={styles.metrics}>
          <div><dt>历史开奖记录</dt><dd>{totalDraws.toLocaleString('zh-CN')} <small>期</small></dd></div>
          <div><dt>已收录数据的彩种</dt><dd>{covered}<small> / {rows.length}</small></dd></div>
        </dl>
      </header>

      <section aria-labelledby="workbench-games">
        <div className={styles.sectionHeader}>
          <div>
            <h2 id="workbench-games">按彩种分析</h2>
            <p>先选彩种，再选要使用的工具。</p>
          </div>
          <Link className={styles.directory} href="/app/games">浏览数据中心 <span aria-hidden="true">↗</span></Link>
        </div>

        <ul className={styles.grid}>
          {rows.map(({ meta, count }) => (
            <li className={styles.card} key={meta.code}>
              <div className={styles.cardHeading}>
                <div>
                  <span className={styles.code}>{meta.code.toUpperCase()}</span>
                  <h3>{meta.name}</h3>
                </div>
                <span className={styles.count}>{count ? `${count.toLocaleString('zh-CN')} 期` : '暂无开奖数据'}</span>
              </div>
              <div className={styles.tools}>
                <Link href={`/app/games/${meta.code}`} aria-label={`${meta.name}开奖记录`}>开奖</Link>
                <Link href={`/app/games/${meta.code}/numbers`} aria-label={`${meta.name}号码分析`}>号码分析</Link>
                <Link href={`/app/games/${meta.code}/predict`} aria-label={`${meta.name}模型实验`}>模型实验</Link>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
