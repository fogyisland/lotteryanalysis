// 后台「训练设置」页。
//
// 与「模型训练」页的分工：
//   · /admin/train         → 训练本身（各彩种训练卡片、训练记录）
//   · /admin/train-settings → **设置**（默认参数、训练预设、训练后端状态）
//   · /admin/model-transfer → 模型迁移（导入/导出）
//   · /admin/validate      → 预测设置与模型验证
//
// 为什么把设置单独拎出来：以前预设编辑、默认轮数、后端状态全挤在训练页里，
// 而训练页最该显眼的是「开始训练」；现在设置有自己的菜单入口，
// 预设编辑器也重做成可读的样子（中文标签不再逐字折行、勾选有颜色、
// 有「全选/清空/设为每天」快捷操作、底部一句话摘要）。
import Link from 'next/link';
import { GAMES } from '../../../lib/games';
import { listTrainPlans } from '../../../../src/lib/train/plans';
import { pool } from '../../../../src/lib/db/client';
import { getTrainConfig } from '../../../../src/lib/settings';
import { nativeBackendInstalled, loadTf } from '../../../../src/lib/predict/tf';
import { FORCE_PURE_JS_ENV } from '../../../../src/lib/predict/backend-env';
import { TrainPlanEditor } from '../train/TrainPlanEditor';
import { TrainDefaultsForm } from './TrainDefaultsForm';

export const dynamic = 'force-dynamic';

interface BackendView {
  installed: boolean;
  native: boolean;
  reason: string | null;
}

/** 探一次原生后端：训练到底跑在哪个后端上，失败原因是什么。 */
async function probeBackend(installed: boolean): Promise<BackendView> {
  try {
    const { native, nativeError } = await loadTf();
    return { installed, native, reason: nativeError };
  } catch (error) {
    return { installed, native: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export default async function TrainSettingsPage() {
  const [trainConfig, plans, backend] = await Promise.all([
    getTrainConfig(pool),
    listTrainPlans(pool),
    probeBackend(nativeBackendInstalled()),
  ]);

  return (
    <section>
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">训练设置</h1>
          <p className="page-lede">
            训练参数、训练预设与训练后端都放在这里。
            预设把「轮数 / 批大小 / 覆盖彩种 / 自动执行时间」固化成可复用的配置：
            手动按预设启动与周计划自动触发用的是同一份。
          </p>
        </div>
      </header>

      <div className="section-heading">
        <div>
          <h2>默认训练参数</h2>
          <p>
            新建训练时的默认值。训练页的「训练轮数」会从这里取，
            不用每次重填。
          </p>
        </div>
      </div>

      <div className="settings-card">
        <TrainDefaultsForm
          defaultEpochs={trainConfig.defaultEpochs}
          defaultBatchSize={trainConfig.defaultBatchSize}
        />
      </div>

      <div className="section-heading">
        <div>
          <h2>训练后端</h2>
          <p>
            原生后端（tfjs-node）训练快约 3 倍；没有它时会退回纯 JS，
            训练慢一个数量级以上，功能完全一致。
          </p>
        </div>
      </div>

      <div className="settings-card train-backend-card">
        {backend.native ? (
          <>
            <p className="train-backend-native">原生（tfjs-node）可用</p>
            <p className="muted">
              训练会跑在原生后端上，100 轮约 30 分钟/彩种。
              想强制只用纯 JS：配置文件里加 <code>{FORCE_PURE_JS_ENV}=1</code> 后重启。
            </p>
          </>
        ) : backend.installed ? (
          <>
            <p className="train-backend-warn">原生后端包已安装，但当前加载失败</p>
            <p className="muted">
              训练会退回纯 JS 后端跑（慢约 3 倍）。
              {backend.reason && <span className="train-backend-reason">原因：{backend.reason}</span>}
            </p>
            <p className="muted">
              常见原因：原生 binding 没下载下来（服务器连不上 storage.googleapis.com）、
              与当前 Node 版本不匹配，或装包发生在 <code>npm run build</code> 之后（必须重新 build）。
              重装并重新构建：
              <code>sudo -u lottery bash scripts/install-tfjs-node.sh && sudo -u lottery npm run build</code>
              （再重启应用）；或直接用纯 JS 训练：在配置文件里加 <code>LOTTERY_ALLOW_SLOW_TRAINING=1</code>。
            </p>
          </>
        ) : (
          <>
            <p><strong>纯 JS（NodeJS 版）</strong> —— 功能一致，训练慢约 3 倍，单次推理快 5.6 倍。</p>
            <p className="muted">
              想要原生后端（训练快 3 倍）：
              <code>sudo -u lottery bash scripts/install-tfjs-node.sh</code>
              （需能连 storage.googleapis.com），然后重新 <code>npm run build</code> 并重启应用；
              重新 npm ci 后要再装一次并重新 build。
              纯 JS 下训练还需要在配置文件里加 <code>LOTTERY_ALLOW_SLOW_TRAINING=1</code>。
            </p>
          </>
        )}
      </div>

      <div className="section-heading">
        <div>
          <h2>训练预设</h2>
          <p>
            每个预设是一份可复用的训练配置：手动按预设启动与周计划自动触发都用它。
            覆盖彩种不勾 = 全部彩种。
          </p>
        </div>
      </div>

      <TrainPlanEditor
        plans={plans.map((plan) => ({
          code: plan.code,
          name: plan.name,
          enabled: plan.enabled,
          epochs: plan.epochs,
          batchSize: plan.batchSize,
          games: plan.games,
          fireAt: plan.fireAt,
          fireDays: plan.fireDays,
        }))}
        games={GAMES.map((game) => ({ code: game.code, name: game.name }))}
      />

      <p className="muted" style={{ marginTop: '18px' }}>
        想改模型文件本身？去 <Link href="/admin/model-transfer">模型迁移</Link>；
        想看模型准不准？去 <Link href="/admin/validate">模型验证</Link>。
      </p>
    </section>
  );
}
