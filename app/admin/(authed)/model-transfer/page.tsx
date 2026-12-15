// 后台「模型迁移」页。
//
// 模型迁移 = 把训练好的模型在**机器之间**搬：
//   · 在本机（Windows / 离线机器）训练 → 打包成 ZIP → 上传到服务器替换；
//   · 或从服务器导出备份，搬到另一台服务器。
//
// 为什么独立成页：它和「训练」是两件事（训练产模型，迁移搬模型），
// 而且是低频操作 —— 混在训练页里只会让人以为每次训练都要上传一遍。
import Link from 'next/link';
import { ModelImportPanel } from '../train/ModelImportPanel';

export const dynamic = 'force-dynamic';

export default function ModelTransferPage() {
  return (
    <section className="admin-main">
      <header className="page-intro">
        <div>
          <span className="eyebrow">系统</span>
          <h1 className="page-title">模型迁移</h1>
          <p className="page-lede">
            把训练好的模型在机器之间搬：在本机训练 → 打包 ZIP → 上传替换；
            或从服务器导出备份，搬到另一台服务器。
            不需要把整库开奖数据搬过去，也不需要重启服务。
          </p>
        </div>
      </header>

      <div className="section-heading">
        <div>
          <h2>上传模型包</h2>
          <p>
            在本机训练完成后用 <code>npm run model:bundle -- &lt;彩种&gt;</code>
            打包成 ZIP（内含 <code>&lt;彩种&gt;-model.json</code> 与
            <code>&lt;彩种&gt;-weights.bin</code>），在这里上传即可替换服务器上的模型。
            特别号区的模型包同样支持。
          </p>
        </div>
      </div>

      <ModelImportPanel />

      <p className="muted" style={{ marginTop: '18px' }}>
        想重新训练？去 <Link href="/admin/train">模型训练</Link>；
        想比较新旧模型谁更准？去 <Link href="/admin/validate">模型验证</Link>。
      </p>
    </section>
  );
}
