import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import Disclaimer from '@/app/game/[code]/predict/Disclaimer';
import PredictClient from '@/app/game/[code]/predict/PredictClient';

export default async function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <Disclaimer />
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/app">个人空间</Link><span aria-hidden="true">/</span>
        <Link href="/app/games">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/app/games/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span><span>模型实验</span>
      </nav>
      <header className="page-intro">
        <div>
          <span className="eyebrow">模型实验 / {meta.code.toUpperCase()}</span>
          <h1 className="page-title">号码分析实验</h1>
          <p className="page-lede">查看统计模型对历史号码的评分与组合排序。模型输出不代表中奖概率或收益保证。</p>
        </div>
      </header>
      <PredictClient gameCode={code} />
    </>
  );
}
