// app/api/progress/route.ts
//
// GET /api/progress?id=xxx —— 长任务的进度查询（初始化向导、后台备份导入共用）。
//
// 为什么需要这个接口：这些操作是**同步的 server action / fetch** ——
// 浏览器拿不到任何中间状态，用户只看到一个转圈的按钮，很容易以为卡住了而重复点击
// （重复建表 / 重复导入 3.8 万期，每次都要重新解析整包）。
//
// 安全：
//   · 只返回**自己那个 id** 的进度（id 是客户端随机生成的 UUID）；
//   · id 有严格白名单校验（它会拼进文件路径 → 必须防路径穿越）；
//   · 进度里只有「在做什么、百分之多少」，没有敏感信息；
//   · **初始化完成后要求已登录**：进度 detail 里会出现数据库错误原文
//     （例如「Access denied for user 'x'@'host'」），不该让任何人凭一个
//     UUID 就能读到。初始化向导期间还没有会话，那时必须放行 —— 否则向导
//     第 ① 页的建表进度条永远不动。
import { NextResponse } from 'next/server';
import { isValidProgressId, readProgress } from '../../../src/lib/setup/progress';
import { getActiveSession } from '../../../src/lib/auth/session';
import { isSetupCompletedInEnvFile } from '../../../src/lib/db/setup-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!isValidProgressId(id)) {
    return NextResponse.json({ error: 'bad_id' }, { status: 400, headers: NO_STORE });
  }

  if (isSetupCompletedInEnvFile()) {
    const session = await getActiveSession();
    if (!session) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });
    }
  }

  const progress = readProgress(id);
  if (!progress) {
    // 没有进度 = 服务端还没写（或者写失败了）。客户端会退化成
    // 「只显示已用时 N 秒」，不影响操作本身。
    return NextResponse.json(
      { id, step: 0, percent: 0, stage: '', detail: '', state: 'unknown', updatedAt: 0 },
      { headers: NO_STORE },
    );
  }
  return NextResponse.json(progress, { headers: NO_STORE });
}
