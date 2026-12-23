import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta, type GameCode } from '@/app/lib/games';
import Disclaimer from '@/app/game/[code]/predict/Disclaimer';
import PredictClient from '@/app/game/[code]/predict/PredictClient';
import AlgorithmNotes from '@/app/game/[code]/predict/AlgorithmNotes';
import ModelTrainingCard from '@/app/components/ModelTrainingCard';
import { getModelStatus } from '@/src/lib/predict/model-status';
import { listTrainJobsForGame } from '@/src/lib/train/db';
import { pool } from '@/src/lib/db/client';
import { getIssueComparison, getModelLeaderboard } from '@/src/lib/predict/version-eval';
import {
  listUsableModels,
  modelFilesPresent,
} from '@/src/lib/predict/model-versions';
import { readTrainingMeta } from '@/src/lib/predict/tf';
import type { ModelIssueRow, PredictModelOption } from '@/app/game/[code]/predict/model-eval-types';
import GameSubNav from '../GameSubNav';

// 模型版本列表、评测数据都随训练/采集变化，不能走静态缓存。
export const dynamic = 'force-dynamic';

export default async function PredictPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { code } = await params;
  const { tab } = await searchParams;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  // 当前生效的模型（本地文件）+ 该彩种的训练记录（数据库）
  const status = getModelStatus(code);
  const jobs = await listTrainJobsForGame(code, 10);

  // 可选的模型版本（当前 + 历史）与它们的实测表现。
  // 右侧栏的「选择模型」和「最近一期各版本预测」都来自这里 —— 客户端组件
  // 不能读库/读文件，必须在服务端查好后以纯数据传下去。
  // meta 已校验存在，它的 code 来自彩票目录，可以安全当作 GameCode。
  const gameCode = meta.code as GameCode;
  const [leaderboard, issueCompare] = await Promise.all([
    getModelLeaderboard(pool, gameCode),
    getIssueComparison(pool, gameCode),
  ]);
  const statsByVersion = new Map(leaderboard.map((row) => [row.version, row]));

  const models: PredictModelOption[] = listUsableModels(code).map((ref) => {
    const modelMeta = readTrainingMeta(ref.modelPath);
    const stats = statsByVersion.get(ref.version);
    return {
      version: ref.version,
      label: ref.label,
      isCurrent: ref.isCurrent,
      available: modelFilesPresent(ref.modelPath),
      trainedAt: modelMeta?.trainedAt ?? null,
      epochs: modelMeta?.epochs ?? null,
      trainDraws: modelMeta?.trainDraws ?? null,
      samples: stats?.samples ?? 0,
      avgBrier: stats?.avgBrier ?? null,
      avgHits: stats?.avgHits ?? null,
      specialHits: stats?.specialHits ?? null,
    };
  });

  const issues: ModelIssueRow[] = issueCompare.map((row) => ({
    issue: row.issue,
    drawDate: row.drawDate,
    actualMain: row.actualMain,
    actualSpecial: row.actualSpecial,
    cells: row.cells.map((cell) => ({
      version: cell.version,
      label: cell.label,
      numbers: cell.numbers,
      special: cell.special,
      hits: cell.hits,
      specialHit: cell.specialHit,
      brier: cell.brier,
    })),
  }));

  return (
    <>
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

      <GameSubNav code={code} name={meta.name} />
      <Disclaimer />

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
              深度学习通道默认加载这一份模型；可在表单或右侧栏
              <strong>切换到历史版本</strong>
              （各版本的实测表现也在右侧栏）
            </span>
          </>
        ) : (
          <>
            <span>未训练 —— 深度学习通道按均匀分布参与融合（贝叶斯与马尔可夫分支照常工作）</span>
            <Link href="/admin/train">去训练</Link>
          </>
        )}
      </div>

      <PredictClient
        gameCode={code}
        models={models}
        issues={issues}
        initialTab={tab === 'bagua' ? 'bagua' : 'ensemble'}
      />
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
