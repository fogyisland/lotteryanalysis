import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '@/app/lib/games';
import Disclaimer from '@/app/game/[code]/predict/Disclaimer';
import PredictClient from '@/app/game/[code]/predict/PredictClient';
import AlgorithmNotes from '@/app/game/[code]/predict/AlgorithmNotes';
import ModelTrainingCard from '@/app/components/ModelTrainingCard';
import { getModelStatus } from '@/src/lib/predict/model-status';
import { listTrainJobsForGame } from '@/src/lib/train/db';

export default async function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  // 当前生效的模型（本地文件）+ 该彩种的训练记录（数据库）
  const status = getModelStatus(code);
  const jobs = await listTrainJobsForGame(code, 10);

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
          <p className="page-lede">
            查看统计模型对历史号码的评分与组合排序，支持按 7+2、6+3 这类复式形态展开。
            {meta.hasSpecial
              ? `本彩种会单独预测${meta.specialLabel ?? '特别号'}并给出关联分析。`
              : ''}
            模型输出不代表中奖概率或收益保证。
          </p>
        </div>
      </header>
      <PredictClient gameCode={code} />
      <AlgorithmNotes gameCode={code} />
      <ModelTrainingCard
        gameCode={code}
        gameName={meta.name}
        current={status.meta}
        jobs={jobs}
      />
    </>
  );
}
