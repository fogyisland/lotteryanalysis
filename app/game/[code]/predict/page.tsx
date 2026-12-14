import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getGameMeta } from '../../../lib/games';
import Disclaimer from './Disclaimer';
import PredictClient from './PredictClient';

/**
 * ⚠ **这是旧链接的兼容页** —— 页面本体已迁到 /app/games/[code]/predict
 * （见 app/game/layout.tsx：/game/* 一律重定向过去）。
 *
 * 所以这里**不需要**再渲染任何东西：布局里的 redirect 会先执行，
 * 本页面的内容永远不会被显示。
 */
export default async function PredictPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const meta = getGameMeta(code);
  if (!meta) notFound();

  return (
    <>
      <Disclaimer />
      <nav aria-label="面包屑" className="breadcrumb">
        <Link href="/game">数据中心</Link><span aria-hidden="true">/</span>
        <Link href={`/game/${code}`}>{meta.name}</Link><span aria-hidden="true">/</span><span>模型实验</span>
      </nav>
      {/* 兼容页会被 layout 重定向掉；传空数据只为满足 PredictClient 的 props。 */}
      <PredictClient gameCode={code} models={[]} issues={[]} />
    </>
  );
}
