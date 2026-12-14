// GET /api/health —— 存活/就绪探针（宝塔、uptime 监控、systemd 都能用）。
//
// 为什么需要：站点卡住时（数据库连接池耗尽、MySQL 重启、磁盘写满），
// 外部只能看到「浏览器一直转圈」。一个明确的 HTTP 状态码能让监控在
// 用户投诉之前就报警。
//
// 设计约束：
//   · **不需要登录**：监控进程没有会话。所以返回体里绝不能有敏感信息 ——
//     只给 ok/db/uptime，不带数据库地址、版本号或错误原文（错误只进服务端日志）。
//   · 数据库没配（还没走初始化向导）不算故障：站点本身是活的，此时 db=unconfigured。
//   · 数据库配了但连不上 → 503。这是「进程活着但不能干活」，必须让监控看见。
//   · 查询 5 秒超时：探针自己不能挂住，否则监控看到的是超时而不是状态。
import { NextResponse } from 'next/server';
import { pool } from '../../../src/lib/db/client';
import { describeDbConfig } from '../../../src/lib/db/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PROBE_TIMEOUT_MS = 5_000;
const NO_STORE = { 'Cache-Control': 'no-store' };

/** 给 `SELECT 1` 加一个硬超时：连接池等待 + 网络都可能永久阻塞。 */
async function probeDatabase(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('health probe timeout')), PROBE_TIMEOUT_MS);
    });
    await Promise.race([pool.query('SELECT 1'), timeout]);
    return true;
  } catch (error) {
    console.error('[health] 数据库探针失败：', error);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(): Promise<Response> {
  // 纯进程存活：能走到这里说明 HTTP 栈是通的。
  const uptimeSeconds = Math.round(process.uptime());

  let configured = false;
  try {
    configured = describeDbConfig().source !== 'missing';
  } catch (error) {
    // 读配置本身出错 → 当作「没配」，不让探针 500。
    console.error('[health] 读取数据库配置失败：', error);
  }

  if (!configured) {
    return NextResponse.json(
      { ok: true, db: 'unconfigured', uptimeSeconds },
      { headers: NO_STORE },
    );
  }

  if (!(await probeDatabase())) {
    return NextResponse.json(
      { ok: false, db: 'down', uptimeSeconds },
      { status: 503, headers: NO_STORE },
    );
  }

  return NextResponse.json({ ok: true, db: 'ok', uptimeSeconds }, { headers: NO_STORE });
}
