import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import CoverTool from './CoverTool';
import GameSubNav from '../GameSubNav';

export const dynamic = 'force-dynamic';

export default async function CoverPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/app/games/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span>
        <span>选号工具</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">选号工具 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">覆盖矩阵</h1>
          <p className="page-lede">
            圈一个心水号码池，生成最省注数的覆盖组合：
            只要池中开出足够多的号，就保证至少有一注命中到指定个数。
            每注同时给出形态评估与「热选度」——
            后者提示的是「这注号码有多少人会买」（同奖时更易分奖），与中奖概率无关。
          </p>
        </div>
      </header>
      <GameSubNav code={code} name={meta.name} />

      <CoverTool
        mainMin={meta.mainMin}
        mainMax={meta.mainMax}
        pickCount={meta.mainCount}
      />

      <p className="admin-hint-note">
        <span aria-hidden="true">ⓘ</span>
        彩票开奖是独立同分布的随机过程，任何模型都不能提高单期中奖概率。
        覆盖矩阵<strong>不提高中奖率</strong>，它省的是「达到某个命中保证所需的注数」，
        而不是让号码更容易开出来。
      </p>
    </>
  );
}
