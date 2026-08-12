# 单服务器部署

## 前置条件

- Ubuntu 22.04+ / Debian 12+（任意 systemd + Node 22+ 发行版）
- Node.js 22+
- nginx（可选，用于 TLS）
- 一个非 root 用户 `lottery`，主目录 `/opt/lottery`
- 数据目录 `/var/lib/lottery/`

## 安装

### 1. 克隆代码

```bash
sudo -u lottery git clone <repo-url> /opt/lottery
cd /opt/lottery
sudo -u lottery npm ci
```

### 2. 配置环境变量

```bash
sudo -u lottery cp .env.example /opt/lottery/.env
sudo -u lottery nano /opt/lottery/.env
```

`.env` 必须包含：

```bash
NODE_ENV=production
PORT=6660
DATA_DIR=/var/lib/lottery
SESSION_SECRET=<openssl rand -base64 48>   # ≥32 字节
LOTTERY_DB=/var/lib/lottery/lottery.db
LOTTERY_RAW_ROOT=/var/lib/lottery/raw
```

生成 `SESSION_SECRET`：

```bash
openssl rand -base64 48
```

### 3. 初始化数据目录

```bash
sudo mkdir -p /var/lib/lottery/raw
sudo chown -R lottery:lottery /var/lib/lottery
```

### 4. 构建

```bash
sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
```

产物在 `.next/standalone/`，自带 `server.js`。

> **必须执行第二条 `cp`。** Next.js standalone 默认*不*把 `.next/static/`
> 复制进 `.next/standalone/`（官方设计是让 CDN 托管这些静态资源）。
> 少了这一步，页面 HTML 能返回 200，但所有 CSS/JS chunk 会 404 —
> 结果是无样式、未 hydrate 的页面。本项目没有 `public/` 目录，
> 所以只需要复制 `static`。每次重新 build 后都要重复这一步。

### 5. 安装 systemd 服务

```bash
sudo scripts/install-systemd.sh
```

### 6. 启动

```bash
sudo systemctl start lottery.service
sudo systemctl status lottery.service
```

### 7. 配置 nginx（可选）

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/lottery
sudo ln -s /etc/nginx/sites-available/lottery /etc/nginx/sites-enabled/
sudo certbot --nginx -d your.domain.example.com
sudo systemctl reload nginx
```

#### SSE / 实时日志

`/admin/logs/<jobUuid>/stream` 是 Server-Sent Events 流，Next.js 路由会下发
`X-Accel-Buffering: no` 响应头告诉 nginx 不要缓冲。但 nginx 默认仍会
buffer 反向代理响应（`proxy_buffering on`）。必须在反代 location 里显式
关掉缓冲，否则日志会卡顿、聚成大块到客户端。

在 nginx 配置中给 `/admin/logs/` 单独加一个 `location`（放在通用 `/`
之前）：

```nginx
location /admin/logs/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_buffering off;
    proxy_cache off;
    proxy_set_header Connection '';
    proxy_http_version 1.1;
}
```

如果用 systemd 单元跑在非 3000 端口（例如 6660），把 `proxy_pass` 改成实际端口，
或直接引用 `upstream lottery_app`（与通用 `/` 同名）。

## 首次访问

浏览器打开 `https://your.domain.example.com/admin`：

- 未登录 → 跳 `/admin/login`
- DB 无 user → 显示「注册管理员」表单
- 提交 email + password（≥8 字符）→ 写 users 表 + 写 session cookie → 进 /admin
- 后续注册入口关闭

## 回滚

```bash
sudo systemctl stop lottery.service
# 切回旧 build：
cd /opt/lottery && git checkout <previous-commit>
sudo -u lottery npm ci && sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
sudo systemctl start lottery.service
```

数据 `/var/lib/lottery/lottery.db` 不在 git 内 — 回滚代码不影响数据。

## 升级

```bash
sudo systemctl stop lottery.service
cd /opt/lottery && git pull
sudo -u lottery npm ci
sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
sudo systemctl start lottery.service
```

#### settings 修改生效时机

- **调度时间** (`schedule.fireAt`)：下一次 60s tick 即生效，无需重启
- **报警 webhook URL / enabled**：下一次 60s tick 或下一次报警触发即生效，无需重启
- **轮询间隔** (`poll.logPollMs` / `poll.heartbeatMs`)：新打开的日志页 / 下一次 `tailLog` 实例生效
- 升级 `instrumentation.ts` / `src/lib/scheduler/*` 代码后需要重启 systemd 服务

## 备份

```bash
sudo systemctl stop lottery.service
sudo tar czf lottery-backup-$(date +%F).tar.gz /var/lib/lottery
sudo systemctl start lottery.service
```

停服再打包是为了避免拷到写入中的 SQLite（WAL 未 checkpoint）。

## 故障排查

| 症状 | 检查 |
|---|---|
| 启动失败 exit 1 | `journalctl -u lottery.service -n 50` |
| SESSION_SECRET 报错 | `.env` 里 `SESSION_SECRET` ≥32 字节 |
| 502 Bad Gateway | `systemctl status lottery`；6660 端口是否监听 |
| /admin 无限重定向 | 浏览器清 cookie；DB 中 users 表是否被清 |
| 页面无样式 / 按钮点击无反应 | 漏了 `cp -r .next/static .next/standalone/.next/`；看浏览器 console 是否 `/_next/static/...` 404 |
| DB 只读 / SQLITE_CANTOPEN | `/var/lib/lottery` 属主是否 `lottery`；unit 里 `ReadWritePaths=/var/lib/lottery` 是否覆盖了 `LOTTERY_DB` 路径 |
