// src/lib/setup/token.ts
//
// 初始化向导的「一次性口令」。
//
// ## 为什么需要
//
// `/setup` 的 server action **必须在「一个账号都还没有」时可用**，所以它没法
// 用会话鉴权。这带来一个真实的接管窗口：
//
//   · 代理把 `/admin/login` 放进了初始化白名单（否则登录页会被重定向到 /setup，
//     形成循环），而登录页上曾经提供开放注册；
//   · `registerUser` 把**第一个**用户设成 admin（向导第 ② 页也用同一个函数）；
//   · 于是「部署完成 → 运维还没走向导」这段时间里，任何能访问到主机的人
//     先注册一个账号，就是管理员；运维随后走完向导，只是多了**第二个**管理员，
//     攻击者依然在。
//   · 更糟的是第 ① 页允许改写 MYSQL_*：攻击者可以先把应用指到自己的库，
//     再在那里注册 → 管理员账号落在他的库上。
//
// 对策：向导的每一步都要求「服务器上的一个口令」。口令的取证方式必须是
// **带外**的（out-of-band）—— 只能从服务器上拿到，无法通过 HTTP 拿到：
//
//   1. `.env` 里显式配置的 `SETUP_TOKEN`（运维自己写，最推荐，重装也不会变）；
//   2. 否则就在服务器上自动生成一个 `data/setup-token`（权限 600），
//      并打印到服务端日志 —— 宝塔的「项目日志」或 SSH 都能看到。
//
// 口令输入一次之后用**密封 cookie**（iron-session seal，2 小时）记下「已解锁」，
// 后面第 ②③④ 页不用反复输入。密封用的是 SESSION_SECRET —— 没有密钥时会
// 顺手生成一把（与第 ① 页的行为一致，见 ensureSessionSecret）。
//
// ## 与「已初始化」的关系
//
// 初始化完成之后，这些 action 一律拒绝（见 setup/actions.ts），口令不再有意义。
// 唯一的例外是「标记还在、但数据库连不上」的死胡同 —— 那时除了口令，还要求
// 运维显式设置 `LOTTERY_ALLOW_REINIT=1`。为什么不能只看「连不上」：数据库
// 抖动 / 连接数打满都能让 `canConnectCurrentDb()` 返回 false，而那不该成为
// 任何人重写 MYSQL_* 的通行证。

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cookies } from 'next/headers';
import { sealData, unsealData } from 'iron-session';
import { envFilePath, readEnvFile } from '../db/setup-config';
import { ensureSessionSecret, isUsableSessionSecret } from '../auth/session';

/** `.env` 里显式指定口令的键名。 */
export const SETUP_TOKEN_KEY = 'SETUP_TOKEN';

/** 「已解锁」cookie 的名字与有效期（2 小时：够走完向导，又不会长期留着）。 */
const PROOF_COOKIE = 'lottery_setup_proof';
const PROOF_TTL_SECONDS = 2 * 60 * 60;

/** 口令熵：24 字节 = 192 位，16 进制后 48 个字符。 */
const TOKEN_BYTES = 24;

/**
 * 口令文件的位置。
 *
 * 跟着 `.env` 走（而不是 `process.cwd()`）：standalone 运行时 cwd 是
 * `.next/standalone/`，跟着 cwd 会让「重新部署」把口令弄丢，
 * 而 `.env` 的目录在两种部署方式下都是稳定的。
 */
export function setupTokenPath(): string {
  return join(dirname(envFilePath()), 'data', 'setup-token');
}

let cached: { path: string; token: string } | null = null;

/** 直接从磁盘读口令（读不到返回空串）。 */
function readTokenFile(path: string): string {
  try {
    // turbopackIgnore：运行时密钥文件，不能被 trace 进构建产物。
    if (!existsSync(/*turbopackIgnore: true*/ path)) return '';
    return readFileSync(/*turbopackIgnore: true*/ path, 'utf8').trim();
  } catch (error) {
    console.error('[setup] 读取初始化口令失败：', error);
    return '';
  }
}

/**
 * 当前生效的初始化口令（没有就生成一个）。
 *
 * 优先级：`SETUP_TOKEN`（进程环境 > .env 文件）> `data/setup-token` > 新生成。
 *
 * ⚠ 这里**故意**把口令打进服务端日志：宝塔面板 / systemd journal 是运维
 * 唯一稳定能看到的地方，而只写文件的话「没有 SSH 只有面板」的运维会卡住。
 * 日志本身不是公开面（不经过 HTTP，不出现在任何页面）。
 */
export function currentSetupToken(): string {
  const path = setupTokenPath();
  if (cached && cached.path === path) return cached.token;

  const fromEnv = (process.env[SETUP_TOKEN_KEY] ?? readEnvFile()[SETUP_TOKEN_KEY] ?? '').trim();
  if (fromEnv) {
    cached = { path, token: fromEnv };
    return fromEnv;
  }

  const fromFile = readTokenFile(path);
  if (fromFile) {
    cached = { path, token: fromFile };
    return fromFile;
  }

  const token = randomBytes(TOKEN_BYTES).toString('hex');
  cached = { path, token };
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // Windows 上只改只读标记，失败不影响可用性。
    }
    console.log(
      `[setup] 已生成初始化口令（写在 ${path}，权限 600）。\n`
      + `[setup] 初始化向导第 ① 页需要它：${token}\n`
      + '[setup] 也可以在 .env 里设 SETUP_TOKEN 自己指定一个。',
    );
  } catch (error) {
    // 落不了盘（目录只读）：进程内仍然认这一把，重启后会换新的 —— 向导一般在
    // 一次进程生命周期内走完，所以还能用。
    console.error(
      '[setup] 初始化口令无法写入磁盘（重启后会换一把新的）：',
      error instanceof Error ? error.message : String(error),
    );
    console.log(`[setup] 本次进程的初始化口令：${token}`);
  }
  return token;
}

/**
 * 校验用户输入的口令。
 *
 * 用 `timingSafeEqual` 比较：口令是唯一的凭证，不给逐字节试探留时间差。
 * 长度不同直接 false（长度本身不是秘密，口令长度是固定的）。
 */
export function verifySetupToken(input: string): boolean {
  const expected = currentSetupToken();
  if (!expected) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(input.trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 运维是否显式允许「已初始化后再重配数据库」（死胡同的逃生门）。 */
export function isReinitAllowed(): boolean {
  const raw = (process.env.LOTTERY_ALLOW_REINIT ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/** 密封证明用的密钥：没有就生成一把（与第 ① 页 ensureSessionSecret 的行为一致）。 */
function proofPassword(): string {
  ensureSessionSecret();
  const secret = process.env.SESSION_SECRET;
  if (!isUsableSessionSecret(secret)) {
    throw new Error('SESSION_SECRET unavailable — cannot seal the setup proof');
  }
  return secret as string;
}

/** 记下「这一路浏览器已经输入过口令」（密封 cookie，2 小时）。 */
export async function grantSetupProof(): Promise<void> {
  const jar = await cookies();
  const value = await sealData(
    { ok: true, at: Date.now() },
    { password: proofPassword(), ttl: PROOF_TTL_SECONDS },
  );
  jar.set(PROOF_COOKIE, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: PROOF_TTL_SECONDS,
  });
}

/** 这个浏览器是否已经解锁过向导。任何异常都按「没解锁」处理。 */
export async function hasSetupProof(): Promise<boolean> {
  try {
    const jar = await cookies();
    const raw = jar.get(PROOF_COOKIE)?.value;
    if (!raw) return false;
    const data = await unsealData<{ ok?: boolean }>(raw, {
      password: proofPassword(),
      ttl: PROOF_TTL_SECONDS,
    });
    return data?.ok === true;
  } catch {
    // 解不开（被改过 / 密钥换了 / 过期）→ 当作没解锁，重新输入口令即可。
    return false;
  }
}

/** 清掉解锁证明（初始化完成后调用）。 */
export async function clearSetupProof(): Promise<void> {
  const jar = await cookies();
  jar.delete(PROOF_COOKIE);
}

/**
 * 作废口令（初始化成功后调用）。
 *
 * 为什么：口令一旦泄露（日志被翻、文件被拷），在「已初始化」状态下虽然
 * 已经用不上了，但只要有人手工删掉 SETUP_COMPLETED（比如照着旧文档做重装），
 * 它立刻又能用。删掉之后下次需要重配时会生成新的。
 */
export function discardSetupToken(): void {
  const path = setupTokenPath();
  try {
    if (existsSync(/*turbopackIgnore: true*/ path)) {
      rmSync(/*turbopackIgnore: true*/ path, { force: true });
    }
  } catch (error) {
    console.error('[setup] 删除初始化口令文件失败（可手工删除）：', error);
  }
  cached = null;
}
