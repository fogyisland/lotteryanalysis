import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { unlinkSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// dev server 首次编译可能 5-10s，给单测 30s
const TEST_TIMEOUT = 30000;

// 用独立 DB 文件确保干净状态
const tmpDb = join(tmpdir(), `lottery-e2e-${Date.now()}.db`);
process.env.LOTTERY_DB = tmpDb;
process.env.SESSION_SECRET = 'a'.repeat(64);
(process.env as Record<string, string>).NODE_ENV = 'development';  // 用 dev server 跑
const PORT = 6789;
process.env.PORT = String(PORT);

/**
 * 「初始化完成」标记要放在**临时文件**里，不能写仓库的 .env
 * （否则会把本机的 /setup 也标成「已完成」）。
 *
 * 为什么需要它：proxy 的守卫是「初始化没走完 → 全部送去 /setup」。
 * 这个 e2e 测的是**已初始化**站点的行为（未登录访问 /admin → 跳登录页），
 * 所以必须让 dev server 看到「已初始化」的标记，否则 /admin 会被送去 /setup
 * 而不是 /admin/login。
 */
const tmpEnvDir = mkdtempSync(join(tmpdir(), 'lottery-e2e-env-'));
const tmpEnvFile = join(tmpEnvDir, '.env');
writeFileSync(tmpEnvFile, "SETUP_COMPLETED='true'\n", 'utf8');
process.env.LOTTERY_ENV_FILE = tmpEnvFile;

let server: ChildProcess;

/**
 * dev server 的输出（尾部 200 条）。
 *
 * 放在模块作用域而不是 beforeAll 内部：断言失败时要把「为什么没跳转」
 * 连同 server 的日志一起打出来 —— server action 返回 {ok:false,error:...}
 * 时状态码是 200，光看状态码完全猜不到是哪个环节失败。
 */
const serverLog: string[] = [];

beforeAll(async () => {
  if (existsSync(tmpDb)) unlinkSync(tmpDb);

  // 共享 schema 的 users 表必须先清空 —— 本文件是**唯一**不做 truncate 的
  // 测试文件，却依赖「一个用户都没有」才能当首个用户注册
  // （registerUser 把第一个用户设成 admin）。
  //
  // 不清的话：上一个测试文件留在 users 表里的行会让注册返回
  // {ok:false,error:'email_taken'} → server action 返回 200 而不是 303，
  // 而断言只看状态码，看不出是「邮箱重复」——表现为这个用例**随机**挂，
  // 且只在全量跑（文件顺序不同）时出现。
  //
  // 只能放在 beforeAll，不能放 beforeEach：本文件 5 个用例互相依赖
  // （第 4 个「用正确凭据登录」要用第 2 个用例刚注册出来的账号）。
  const { getTestPool } = await import('../setup.js');
  const { truncateAllTables } = await import('../_lib/truncate.js');
  await truncateAllTables(getTestPool());

  // 检测 PORT 是否被占 — 如果上次测试残留了 dev server
  const { createServer } = await import('node:net');
  const portFree = await new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(PORT, 'localhost');
  });
  if (!portFree) {
    throw new Error(
      `port ${PORT} is in use — another dev server is still running. ` +
      `Run: taskkill /F /IM node.exe (or find the process on port ${PORT})`
    );
  }
  // Windows 上 spawn('npx') 会失败 — 用 shell 让 OS 自己解析 .cmd
  server = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    env: { ...process.env },
    stdio: 'pipe',
    shell: true,
  });
  // `stdio: 'pipe'` 必须持续排空。Next dev 会往 stdout/stderr 写大量编译警告，
  // 没人读取时管道缓冲区写满，子进程阻塞在日志写入上，后续请求全部挂起
  // （表现为后半段用例 30s 超时）。这里只保留尾部日志，失败时报出来。
  const keepTail = (chunk: Buffer): void => {
    serverLog.push(chunk.toString());
    if (serverLog.length > 200) serverLog.splice(0, serverLog.length - 200);
  };
  server.stdout?.on('data', keepTail);
  server.stderr?.on('data', keepTail);

  // 等到 /admin/login 真的响应（最长 30s；首次编译可能 10s+）
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://localhost:${PORT}/admin/login`, { redirect: 'manual' });
      if (r.status > 0) return;
    } catch {
      // server 还没就绪
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`dev server failed to start within 30s\n${serverLog.join('').slice(-2000)}`);
}, 45000);

afterAll(async () => {
  if (server?.pid) {
    // Windows 下 shell:true spawn 出来的是 npx.cmd，SIGKILL 不能直接杀孙进程。
    // 用 taskkill /T /F 杀整棵进程树。
    try {
      const { execFileSync } = await import('node:child_process');
      execFileSync('taskkill', ['/F', '/T', '/PID', String(server.pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      // 进程可能已经死了
    }
  }
  // 等 server 真的释放 DB 文件 + 端口
  await new Promise((r) => setTimeout(r, 1000));
  try {
    if (existsSync(tmpDb)) unlinkSync(tmpDb);
  } catch {
    // best-effort
  }
  try {
    rmSync(tmpEnvDir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

// Next.js 16 server actions 通过特殊 form 字段分派：hidden inputs include
//   $ACTION_REF_1 (空), $ACTION_1:0 (action 元数据), $ACTION_1:1 (= [null] 即 bound args), $ACTION_KEY
// 表单用 multipart/form-data POST，Origin 必须匹配 Host 通过 CSRF 检查。
// 我们先 GET /admin/login 抽出这些值，再 POST 触发对应的 server action。

interface ActionMeta {
  id: string;
  key: string;
}

async function getActionMeta(path = '/admin/login'): Promise<ActionMeta> {
  const r = await fetch(`http://localhost:${PORT}${path}`, { redirect: 'manual' });
  const html = await r.text();
  const idMatch = html.match(/ACTION_1:0" value="\{(?:&quot;|")id(?:&quot;|")?:(?:&quot;|")([a-f0-9]+)(?:&quot;|")/);
  const keyMatch = html.match(/ACTION_KEY" value="([^"]+)"/);
  if (!idMatch || !keyMatch) {
    throw new Error(`failed to extract action metadata from page (id=${!!idMatch}, key=${!!keyMatch})`);
  }
  return { id: idMatch[1]!, key: keyMatch[1]! };
}

async function postServerAction(
  meta: ActionMeta,
  fields: Record<string, string>,
): Promise<Response> {
  const boundary = `----formdata-${Date.now()}`;
  const allFields: Array<[string, string]> = [
    ['$ACTION_REF_1', ''],
    ['$ACTION_1:0', `{"id":"${meta.id}","bound":"$@1"}`],
    ['$ACTION_1:1', '[null]'],
    ['$ACTION_KEY', meta.key],
    ...Object.entries(fields),
  ];
  const parts = allFields.map(([k, v]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`
  );
  const body = parts.join('') + `--${boundary}--\r\n`;
  return fetch(`http://localhost:${PORT}/admin/login`, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Origin': `http://localhost:${PORT}`,
    },
    redirect: 'manual',
  });
}

/**
 * 断言「server action 成功 → 3xx 重定向」。
 *
 * 失败时把**响应体**和 dev server 的日志尾部一起打出来：server action
 * 返回 {ok:false,error:'...'} 时 HTTP 状态码是 200，光看状态码根本猜不到
 * 是哪个环节失败（口令没写、邮箱重复、配额限流、DB 写入失败…）。
 */
async function expectRedirect(r: Response, what: string): Promise<void> {
  if ([302, 303, 307].includes(r.status)) return;
  const body = await r.text().catch(() => '(响应体读不出来)');
  console.error(`[e2e] ${what}：期望 3xx 重定向，实际 ${r.status}`);
  console.error(`[e2e] 响应体：${body.slice(0, 800)}`);
  console.error(`[e2e] dev server 日志尾部：\n${serverLog.join('').slice(-3000)}`);
}

describe('e2e auth flow', () => {
  it('redirects unauthenticated /admin to /admin/login', async () => {
    const r = await fetch(`http://localhost:${PORT}/admin`, { redirect: 'manual' });
    // 接受 302/303/307 任意一种 redirect 状态码
    expect([302, 303, 307]).toContain(r.status);
    expect(r.headers.get('location')).toContain('/admin/login');
  }, TEST_TIMEOUT);

  it('registers first user and sets session cookie', async () => {
    const meta = await getActionMeta('/admin/login?mode=register');
    const r = await postServerAction(meta, {
      email: 'admin@example.com',
      password: 'hunter2-correct',
    });
    await expectRedirect(r, '注册首个用户');
    // server action 成功后 redirect → 303
    expect([302, 303, 307]).toContain(r.status);
    const setCookie = r.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('lottery_session');
  }, TEST_TIMEOUT);

  it('second registration succeeds as member (open registration)', async () => {
    const meta = await getActionMeta('/admin/login?mode=register');
    const r = await postServerAction(meta, {
      email: 'other@example.com',
      password: 'another-pass',
    });
    await expectRedirect(r, '注册第二个用户');
    // 注册成功 → 重定向到个人空间，并下发会话 cookie
    expect([302, 303, 307]).toContain(r.status);
    expect(r.headers.get('location')).toBe('/app');
    expect(r.headers.get('set-cookie') ?? '').toContain('lottery_session');
  }, TEST_TIMEOUT);

  it('subsequent login with correct creds works', async () => {
    const meta = await getActionMeta();
    const r = await postServerAction(meta, {
      email: 'admin@example.com',
      password: 'hunter2-correct',
    });
    expect([302, 303, 307]).toContain(r.status);
    const setCookie = r.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('lottery_session');
  }, TEST_TIMEOUT);

  it('login with wrong password fails with delay', async () => {
    const meta = await getActionMeta();
    const start = Date.now();
    const r = await postServerAction(meta, {
      email: 'admin@example.com',
      password: 'wrong-password',
    });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(450);  // 500ms 延迟
    expect([302, 303, 307]).not.toContain(r.status);
  }, TEST_TIMEOUT);
});
