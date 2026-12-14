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

      {/* 当前生效的模型 —— 放在最上面：不然要滚过整个表单才看到
          「模型与训练记录」卡片（它在页面最下方）。 */}
      <div className="predict-model-bar">
        <strong>当前模型</strong>
        {status.present && status.meta ? (
          <>
            <code>{status.meta.version}</code>
            <span>· {status.meta.epochs} 轮</span>
            {status.meta.finalLoss !== null && (
              <span>· 最终损失 {status.meta.finalLoss.toFixed(4)}</span>
            )}
            {status.meta.trainDraws !== null && (
              <span>· 训练数据 {status.meta.trainDraws.toLocaleString('zh-CN')} 期</span>
            )}
            <span>
              · 训练于 {new Date(status.meta.trainedAt).toLocaleString('zh-CN', { hour12: false })}
            </span>
            <span className="predict-model-bar-hint">
              点下面的「生成号码分析」时，深度学习通道会
              <strong>自动加载</strong>这一份模型
            </span>
          </>
        ) : (
          <>
            <span>未训练 —— 深度学习通道按均匀分布参与融合（贝叶斯与马尔可夫分支照常工作）</span>
            <Link href="/admin/train">去训练</Link>
          </>
        )}
      </div>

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
