# /admin 鉴权 + 单服务器部署骨架 — 设计

日期：2026-08-11

> 这是 `/admin` 后台 4 个子项目之外的**新方向**：
> 在保留子项目 1/4 Dashboard 只读的基础上，加 auth + 单服务器部署骨架，
> 把项目从「local dev 工具」升级为「可部署的 Node.js 应用」。
>
> 后续子项目 2/4（trigger + replay）、3/4（实时日志）、4/4（调度 + 报警 + 设置）以及
> 报表导出，会在这个骨架上逐个叠加。

## 目标

让项目从单用户 localhost 工具升级为可部署到单台服务器的应用：

1. **公众可访问前台**（`/`、`/game/{code}`），无需登录
2. **仅管理员可访问 `/admin/*`**，需要邮箱+密码登录
3. **首个访问者注册**：部署后第一个访问 `/admin/login` 的人完成注册；后续注册入口关闭
4. **可单服务器部署**：standalone build + systemd + nginx + 持久数据目录

## 部署场景

- **目标形态**：单台 VPS / 裸金属，跑一个 Node.js 进程，systemd 托管，nginx 反代提供 TLS
- **数据持久**：SQLite (`lottery.db`) + raw 存档，全部放在 `$DATA_DIR`
- **本地 dev 不变**：`npm run dev -p 6660`，跳过所有 production-only 检查
- **不**用 Docker / Vercel / 多实例负载均衡（raw 存档写本地 + 单进程足够）

## 范围（做什么）

### Auth

- **库依赖**：`iron-session`（加密 cookie）+ `bcrypt`（@types/bcrypt）
- **users 表**：`id, email UNIQUE, password_hash, created_at, last_login_at`
- **首个访问者注册**：DB 无 user → 注册表单；DB 有 user → 登录表单
- **登录**：`POST /admin/login` → bcrypt.compare → 写 session cookie → 302 `/admin`
- **中间件**：Next.js 16 已把 `middleware.ts` 重命名为 `proxy.ts`（见 `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/middleware.md`）。项目根放 `proxy.ts`，导出 `proxy(request)` 函数，拦 `/admin/(.*)`（除 `/admin/login`），无 cookie → 302 `/admin/login`
- **登出**：`POST /admin/logout` → 清 cookie → 302 `/admin/login`
- **会话**：7 天滚动过期，httpOnly + secure(prod) + sameSite=lax

### 部署

- `next.config.ts` 加 `output: 'standalone'`
- 启动命令：`PORT=6660 DATA_DIR=/var/lib/lottery SESSION_SECRET=… node .next/standalone/server.js`
- `deploy/lottery.service`：systemd unit 文件
- `deploy/nginx.conf`：示例反向代理 + TLS
- `scripts/install-systemd.sh`：一键安装脚本
- `docs/DEPLOY.md`：单服务器部署文档（环境、迁移、首次部署、回滚）
- 数据布局：
  ```
  $DATA_DIR/
    lottery.db
    raw/
      {gameCode}/{batchId}/{file.json}
      {gameCode}/.log/{jobId}.log
  ```

### 安全

- `SESSION_SECRET` 缺失时（production 模式）启动直接失败 — `throw new Error(...)`
- bcrypt cost = 12（约 250ms）
- 登录失败：固定 500ms 延迟，防时序攻击
- 限流：单 IP 5 次失败 / 5 分钟，进程内 LRU Map（单服务器够用）
- 注册关闭后 `POST /admin/login` 携带 `register=1` 直接 403

## 范围（不做什么）

- ❌ 子项目 2/4（trigger + replay UI）—— 下个 plan
- ❌ 子项目 3/4（实时日志流）—— 后续 plan
- ❌ 子项目 4/4（调度 + 报警 + 设置）—— 后续 plan
- ❌ 报表 / CSV 导出 —— 后续 plan
- ❌ 多用户 / 角色 / 权限粒度
- ❌ 邮箱验证 / 找回密码（首访问者注册假设本人）
- ❌ OAuth / 2FA
- ❌ Docker / Vercel / 多实例
- ❌ 公网注册（注册窗口一次性开关）

## 架构

```
浏览器
  │
  ├─→ /                 (public, 无 auth)
  ├─→ /game/{code}      (public, 无 auth)
  │
  └─→ /admin/**         (auth required)
        ├─ /admin/login  (GET 表单, POST 鉴权)
        ├─ /admin        (sub-project 1/4 Dashboard)
        └─ /admin/logout (POST 登出)

Next.js 16 (Turbopack)
  ├─ proxy.ts ───────── 拦 /admin/**，检查 session cookie
  ├─ app/admin/login/{page,actions}.tsx
  ├─ app/admin/logout/route.ts
  └─ src/lib/auth/{session,password}.ts
        │
        └─ app/lib/db.ts ── 启机跑 migration 001_add_users.sql
              └─ SQLite (lottery.db)
```

## 路由 / 接口

### 公开

| 路径 | 方法 | 说明 |
|---|---|---|
| `/` | GET | 首页（彩种列表，现状） |
| `/game/{code}` | GET | 彩种详情（现状） |
| `/game/{code}/numbers` | GET | 号码分布（现状） |

### Admin

| 路径 | 方法 | auth | 说明 |
|---|---|---|---|
| `/admin/login` | GET | — | 登录/注册表单（DB 状态切换） |
| `/admin/login` | POST | — | register=1 + email + password → 写 user + 写 session |
| `/admin/login` | POST | — | (无 register) + email + password → 校验 + 写 session |
| `/admin/logout` | POST | session | 清 cookie → 302 `/admin/login` |
| `/admin` | GET | session | Dashboard（sub-project 1/4） |
| `/admin/**` | GET | session | 后续子项目 |

### API contract

```
POST /admin/login
  Body: { email: string, password: string, register?: '1' }
  Resp:
    302 /admin                (成功 → session cookie)
    400 {error: 'invalid_email'}
    401 {error: 'bad_credentials'} (登录失败 / 限流)
    403 {error: 'registration_closed'} (DB 已有 user 时传 register=1)
```

## 数据模型

```sql
-- migration 001_add_users.sql
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
```

迁移由 `app/lib/db.ts` 启动时跑（已有 `open()` 入口加一次性检查）。
`IF NOT EXISTS` 保证幂等。

## 会话格式（iron-session）

```typescript
interface SessionPayload {
  userId: number;
  email: string;
  createdAt: number;  // session 创建时间戳，>7 天视为过期
}
```

- cookie 名：`lottery_session`
- 长度：~200 bytes
- 配置：
  ```typescript
  {
    cookieName: 'lottery_session',
    password: SESSION_SECRET,   // ≥32 bytes
    cookieOptions: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,  // 7 天
    },
  }
  ```

## 安全要点（详细）

1. **SESSION_SECRET 校验**：production 模式下启动时若 env 缺失或 < 32 bytes → `throw`
2. **bcrypt cost = 12**：单次 hash ~250ms（10 + log2(2^12) ≈ 12 iterations），单服务器足够
3. **时序攻击防护**：登录失败无论用户存在与否都走 `await sleep(500)` + bcrypt verify
4. **限流**：`Map<string, { fails: number, resetAt: number }>`，单 IP 5 次 / 5 分钟
5. **CSRF**：登出用 POST（GET 无副作用）；登录表单有 origin 校验（middleware 检查 origin === host）
6. **密码强度**：≥ 8 字符（首注册时若 < 8 → 400）
7. **Cookie secure flag**：仅 production 启用（dev 用 http://localhost）

## 文件清单

### 新建

- `proxy.ts`（项目根 Next.js 16 约定；旧的 `middleware.ts` 已 deprecated）
- `app/admin/login/page.tsx`
- `app/admin/login/login-form.tsx`（client component，'use client'）
- `app/admin/login/actions.ts`（server actions：register / signin）
- `app/admin/logout/route.ts`
- `src/lib/auth/session.ts`（iron-session 配置 + getSession / requireSession）
- `src/lib/auth/password.ts`（bcrypt hash + verify + cost=12）
- `src/lib/auth/rate-limit.ts`（LRU Map 限流）
- `src/lib/db/migrations/001_add_users.sql`
- `app/lib/db-migrations.ts`（启机跑 migration 一次）
- `deploy/lottery.service`
- `deploy/nginx.conf`
- `scripts/install-systemd.sh`
- `docs/DEPLOY.md`
- `test/auth/password.test.ts`
- `test/auth/session.test.ts`
- `test/auth/users-bootstrap.test.ts`
- `test/auth/proxy.test.ts`（用 fetch 跑 Next.js dev server）

### 修改

- `next.config.ts`：加 `output: 'standalone'`
- `app/admin/layout.tsx`：右上角加「登出」按钮（`<form action="/admin/logout" method="post">`）
- `app/admin/page.tsx`：不变（仍是 sub-project 1/4 的 Dashboard）
- `app/lib/db.ts`：`open()` 后跑 migration（一次性表存在性检查）
- `package.json`：
  - 加 dep：`iron-session`、`bcrypt`、`@types/bcrypt`
  - 加 script：`build:standalone`（如果需要单独命令）

## 数据流（典型场景）

### 首次部署

```
1. operator 在服务器 git pull
2. npm ci && npm run build    → .next/standalone/
3. sudo scripts/install-systemd.sh   → 注册 lottery.service
4. 启动 → systemd → SESSION_SECRET 检测 → 通过
5. 启机跑 migration 001_add_users.sql → users 表创建
6. 浏览器访问 https://your.domain/admin
7. middleware 拦截 → /admin/login
8. DB users 表空 → 显示「注册」表单
9. 提交 email + password → bcrypt hash → 写 users → 写 cookie → /admin
10. 后续访问 /admin/** 通过
```

### 注册关闭后的访问

```
1. /admin/** → middleware 检查 cookie → 通过
2. /admin/login 直接 POST → 鉴权 → 写 cookie → /admin
3. /admin/login POST 携带 register=1 → 403 registration_closed
```

## 错误处理

| 场景 | 行为 |
|---|---|
| SESSION_SECRET 缺失（prod） | 启动抛错，systemd 标 failed |
| `lottery.db` 不可写 | 启机 migration 抛错，systemd 重启（crash loop） |
| bcrypt hash 失败 | 登录返回 500（不是 401，避免泄露信息） |
| 登录失败 6 次 / 5 分钟 | 429 Too Many Requests |
| 注册窗口关闭 + 传 register=1 | 403 + UI 文案「注册已关闭」 |
| cookie 过期 | middleware 302 → /admin/login，UI 提示「会话已过期，请重新登录」 |

## 测试

### 必测

**`test/auth/password.test.ts`** —— 2 个 case：
- `hash('hunter2')` → bcrypt 格式串；`verify` 同密码 → true
- `verify` 错密码 → false

**`test/auth/session.test.ts`** —— 3 个 case：
- encode + decode 往返相等
- 修改 cookie payload 后解码 → 签名不匹配 → throw
- maxAge 到期后 → 拒

**`test/auth/users-bootstrap.test.ts`** —— 3 个 case：
- 空 DB → `registerUser(email, password)` 成功 → users 表有 1 行
- 有 user → `registerUser` 抛 `RegistrationClosedError`
- `signInUser(email, wrong)` → throw `BadCredentialsError`

**`test/auth/proxy.test.ts`** —— 4 个 case（用 fetch 跑 Next.js dev server）：
- `GET /admin` 无 cookie → 302 `/admin/login`
- `GET /admin/login` 无 cookie → 200（注册表单）
- `POST /admin/login` 注册 → 302 + cookie
- 后续 `GET /admin` 带 cookie → 200

### 不测

- bcrypt 性能（time-only）
- iron-session 内部加密
- nginx 反代配置（部署后手测）

## 实施分解（7 task）

1. migration + users 表 + password.ts
2. session.ts + rate-limit.ts + proxy.ts 框架
3. login page + actions（注册 + 登录）
4. logout route
5. proxy 路由保护 + 端到端测试
6. next.config standalone + systemd + nginx + DEPLOY.md
7. 端到端 smoke（启机 → 迁移 → 注册 → 登录 → 登出 → 部署模式）

每 task 独立 commit、独立可测。

## Self-Review（写 spec 时）

- ✅ 覆盖「目标」「部署场景」「范围」「架构」「接口」「数据模型」「会话」「安全」「文件清单」「数据流」「错误处理」「测试」
- ✅ 无 TBD / TODO / "fill in details"
- ✅ 子项目 2/4 / 3/4 / 4/4 边界清晰：本 plan 只做 auth + 部署骨架，不越权
- ✅ 复用既有 sub-project 1/4（`app/admin/page.tsx` 不重写）
- ✅ 安全考虑齐全（bcrypt cost、限流、CSRF、Cookie flags、SESSION_SECRET 校验）
- ✅ 测试范围明确（auth 单测 + middleware 集成测；不测 bcrypt 性能）

## 执行交接

完成后由 writing-plans 拆 task 出实现计划。