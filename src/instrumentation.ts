// src/instrumentation.ts
//
// 进程启动钩子：建表补列 → 播种补齐 → 起调度器。
//
// ⚠ 这里**只能**用动态 import，不能用静态 import。
//
// Next.js 会把 instrumentation 同时编译成 Node 与 Edge 两份（见 next/dist/build/
// entries.js：instrumentation hook 会同时 onServer() 和 onEdgeServer()）。静态
// import 会把整棵 Node-only 依赖树拖进 Edge 分包：
//
//   src/lib/scheduler/tick.ts → jobs/runner.ts、train/runner.ts、backup/scheduled.ts
//                             → node:child_process / node:fs / node:zlib
//                             → process.kill / process.cwd / process.platform
//
// 于是 Turbopack 每次编译都刷几十条 “not supported in the Edge Runtime” 警告，
// 且 dev 下每次热更新重复刷屏，把真正的错误日志淹掉。
//
// 动态 import 配合开头的 NEXT_RUNTIME 守卫可以解决这个问题：Edge 编译时
// `process.env.NEXT_RUNTIME` 被静态替换成 'edge'，守卫后面的代码整体是死代码，
// 动态 import 随之被摇掉，Edge 分包里只剩 Next 运行时本身。
//
// 这也是 Next.js 官方文档给的标准写法（runtime 分支 + 动态 import）。

declare global {
  // eslint-disable-next-line no-var
  var __lotterySchedulerStarted: boolean | undefined;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (globalThis.__lotterySchedulerStarted) return;
  globalThis.__lotterySchedulerStarted = true;

  // 动态加载：模块顶层会 createPool（依赖数据库配置），配置缺失时这里
  // 抛错。要让进程继续起来（页面提示连不上数据库，而不是整个服务起不来），
  // 所以单独 try/catch，不让 register() reject。
  let ensureSchema: () => Promise<void>;
  let seedDatabase: (db: import('./lib/db/client').Db) => Promise<{
    gamesInserted: number;
    settingsInserted: number;
    sourcesNormalized: number;
  }>;
  let runTickSafely: () => Promise<unknown>;
  let pool: import('./lib/db/client').Db;
  try {
    ({ ensureSchema, pool } = await import('./lib/db/client'));
    ({ seedDatabase } = await import('./lib/db/seed'));
    ({ runTickSafely } = await import('./lib/scheduler/tick'));
  } catch (error) {
    console.error('[boot] 启动依赖加载失败（检查数据库配置与 MYSQL_* 环境变量）：', error);
    return;
  }

  // 未配置数据库连接时提示一次：这时只有 /setup（初始化向导）能用。
  //
  // 关键：**没有连接参数就不要去试连**。否则会打出一串让人以为「服务坏了」的
  // 错误（Access denied for user ''@'localhost'），而真相只是「还没配」。
  // 建表与播种都跳过 —— /setup 第 ④ 页会做同样的事。
  let describeDbConfig: () => { source: string };
  try {
    ({ describeDbConfig } = await import('./lib/db/config'));
  } catch (error) {
    console.error('[boot] 加载数据库配置模块失败：', error);
    return;
  }
  const dbConfigured = describeDbConfig().source !== 'missing';
  if (!dbConfigured) {
    console.warn('[boot] 尚未配置数据库连接 —— 请访问 /setup 完成初始化向导。');
    console.warn('[boot] 跳过建表与播种（没有连接参数可试）。');

    // 会话密钥也提示一下：没有它，/admin/login 会直接 500（而不是给一句
    // 人话）。向导第 ① 页会自动生成一个。
    try {
      const { hasSessionSecret } = await import('./lib/auth/session');
      if (!hasSessionSecret()) {
        console.warn(
          '[boot] 缺少 SESSION_SECRET（需 ≥ 32 字节）—— /admin/login 会返回 500。'
          + '访问 /setup 的第 ① 页会自动生成一个；或手动写进配置文件后重启。',
        );
      }
    } catch (error) {
      console.error('[boot] 检查 SESSION_SECRET 失败：', error);
    }

    // 调度器照常启动：/setup 第 ① 页填好连接后，下一个 tick 就能正常干活，
    // 不需要重启服务。tick 自己会在「还没配置」时安静跳过。
    const interval = setInterval(() => {
      void runTickSafely();
    }, 60_000);
    interval.unref?.();
    return;
  }

  // 数据库结构自动更新：建表（CREATE TABLE IF NOT EXISTS）、补列、补索引。
  //
  // 全部幂等 —— 每次重启都会跑一遍，缺什么补什么，不碰已有数据。
  // 所以「换了新版本 → 重启应用 → 结构自动跟上」，不需要手工跑迁移。
  //
  // 失败不阻止进程启动（页面会显示连不上数据库，而不是服务直接起不来），
  // 但一定要把原因说清楚：多半是数据库账号缺 CREATE / ALTER / INDEX 权限。
  try {
    await ensureSchema();
    const { getSchemaStatus } = await import('./lib/db/schema-version');
    const status = await getSchemaStatus(pool).catch(() => null);
    console.log(
      '[boot] 数据库结构已自动更新（建表 / 补列 / 补索引，幂等）。'
      + (status ? ` 结构版本：${status.dbVersion ?? '未记录'}（程序期望 ${status.appVersion}）` : ''),
    );
  } catch (error) {
    console.error(
      '[boot] 数据库结构自动更新失败：', error,
      '\n[boot] 请确认数据库账号有 CREATE / ALTER / INDEX 权限；'
      + '或手动执行一次：sudo -u lottery npx tsx scripts/migrate-schema.ts',
    );
  }

  // 种子补齐：彩种玩法元数据 + 默认设置。
  //
  // 为什么每次启动都跑：设置键和彩种列是「代码 → 数据库」的投影，代码新增了
  // 配置项或彩种字段后，老库里就缺对应的行。只在初始化向导里播种一次是不够的
  // ——向导早就跑过的库永远补不上新键（例如 collect / retention / backup）。
  // seedDatabase 幂等且不覆盖用户改过的值，可以放心每次启动执行。
  try {
    const result = await seedDatabase(pool);
    if (result.gamesInserted > 0 || result.settingsInserted > 0 || result.sourcesNormalized > 0) {
      console.log(
        `[boot] 种子补齐：新增彩种 ${result.gamesInserted}，新增设置 ${result.settingsInserted}，`
        + `数据源去重 ${result.sourcesNormalized}`,
      );
    }
  } catch (error) {
    console.error('[boot] seed failed:', error);
  }

  // 代理设置：进程启动时加载一次（后台改设置时会即时刷新，这里只是兜底
  // ——比如改了配置但没重启，通知类的出站请求也能用上新代理）。
  //
  // 采集脚本是独立的进程，它自己会读一遍数据库 ✓。
  try {
    const { getProxyConfig } = await import('./lib/settings');
    const { setFetchProxy, setProxyScopes, getFetchProxy } = await import('./lib/http');
    const { maskProxyUrl } = await import('./lib/proxy');
    const cfg = await getProxyConfig(pool);
    setFetchProxy(cfg.url);
    setProxyScopes(cfg.scopes);
    const proxy = getFetchProxy();
    if (proxy) {
      console.log(
        `[boot] 代理：${maskProxyUrl(proxy)}，范围：${cfg.scopes.join('、') || '（无）'}`,
      );
    }
  } catch (error) {
    console.error('[boot] 加载代理设置失败（按直连处理）：', error);
  }

  const interval = setInterval(() => {
    void runTickSafely();
  }, 60_000);
  // 不让调度器阻止 Next.js 进程退出
  interval.unref?.();
}
