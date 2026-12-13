// app/api/setup/progress/route.ts
//
// GET /api/setup/progress?id=xxx —— 初始化向导的进度查询。
//
// 为什么需要这个接口：第 ① 页要建 16 张表（约 17 秒）、第 ④ 页要导入 3.8 万期
// 历史数据（约 16 秒），都是**同步的 server action** —— 浏览器拿不到中间状态，
// 页面只有一个转圈按钮。用户会以为卡住了，然后重复点。
//
// 这里让服务端把进度写进文件、客户端轮询这个接口，把「正在做什么」显示出来。
//
// 安全：
//   · 只返回**自己那个 id** 的进度（id 是客户端随机生成的 UUID）；
//   · id 有严格白名单校验（只允许字母数字下划线连字符）—— 它会拼进文件路径，
//     必须是白名单字符，否则就是路径穿越；
//   · 进度里只有「在做什么、百分之多少」，没有任何敏感信息。

import { NextResponse } from 'next/server';
import { isValidProgressId, readProgress } from '../../../../src/lib/setup/progress';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!isValidProgressId(id)) {
    return NextResponse.json({ error: 'bad_id' }, { status: 400 });
  }
  const progress = readProgress(id);
  if (!progress) {
    // 没有进度 = 服务端还没写（或者写失败了）。客户端会退化成
    // 「只显示已用时 N 秒」，不影响初始化本身。
    return NextResponse.json(
      { id, step: 0, percent: 0, stage: '', detail: '', state: 'unknown', updatedAt: 0 },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return NextResponse.json(progress, { headers: { 'Cache-Control': 'no-store' } });
}
