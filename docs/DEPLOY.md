# 单服务器部署

## 两种上线路径

| 方式 | 适用 | 步骤 |
| --- | --- | --- |
| **A. 交付包（`Up/`）** | 生产发布、可控的代码快照 | 本地 `npm run pack:up` → tar/scp → 服务器 `npm ci` + `npm run build` |
| **B. 克隆仓库** | 开发机、临时环境 | 服务器 `git clone` + `npm ci` + `npm run build` |

A 方式的**质量门禁在本地**：类型检查 + 单元测试都在打包脚本里跑过，服务器只负责
构建与运行，不做任何验证。

> 打包入口是 `python scripts/copy-to-up.py`（不设 npm script）——这样交付包里的
> `package.json` 与仓库完全一致，不会出现「脚本在、但入口命令不存在」的错位。

## 本地交付包（`Up/`）

```bash
python scripts/copy-to-up.py                  # 打包
python scripts/copy-to-up.py --with-build     # 额外在本地跑一次 next build
UP_DEST=/tmp/up python scripts/copy-to-up.py  # 改目标目录（默认 ./Up）
```

流程（`scripts/copy-to-up.py`）：

1. **质量门禁**：`npx tsc --noEmit` → `npx vitest run`
   （本项目没有 ESLint，所以门禁是这两步；任一步失败就退出，
   `Up/` 保留上一次的好包，不会产出半成品）
2. 拷白名单到 `Up.staging/`：`app/` `src/` `content/` `deploy/` `docs/`（运维文档）
   `scripts/`（运维脚本白名单）`data/models/`（已提交的模型拓扑）+ 根配置文件
3. **包内自检**：必需文件齐全、无测试文件、无 `.env` / `node_modules`、
   `package.json` 可解析且有 `build`/`start`、依赖里有 `tsx`（运行时 spawn 用）
4. 自检通过才替换：删旧 `Up/` → `Up.staging/` 改名 `Up/`

包内**不含**：测试、密钥、`.next`、`node_modules`、`data/raw`（运行期产生）、
模型权重 `*.bin`（走「模型导入」ZIP 落盘）。

上传与部署：

```bash
# 打包（Windows 用 scripts/make-tar.py —— 自带的 tar.exe 处理不了带括号/方括号的目录名）
python scripts/copy-to-up.py --with-build
python scripts/make-tar.py lottery-up-20261213-758fe02.tar.gz

scp lottery-up-*.tar.gz user@server:/opt/
# 服务器 —— 推荐用部署脚本（解包→构建→拷 static→自检→重启→复检，带回滚）
sudo bash /www/lottery/scripts/deploy.sh /www/lottery/lottery-up-20261215.tar.gz
```

> 🤖 **以后就用 `scripts/deploy.sh` 吧** —— 手工步骤漏一行就会整站白屏
> （现场漏过两次：漏拷 static → ChunkLoadError；漏 `rm -rf .next` → 新旧 chunk 混用）。
> 脚本把正确顺序固化下来，每步都有检查，任何一步不过就**自动回滚**到上一个构建。
>
> 手工步骤（脚本内部就是这些，别再漏）：
>
> ```bash
> cd /www/lottery
> tar -xzf lottery-up-*.tar.gz && cp -a Up/. . && rm -rf Up
> rm -rf .next
> sudo -u lottery npm run build
> sudo -u lottery cp -r .next/static .next/standalone/.next/
> sudo -u lottery bash scripts/verify-standalone.sh
> sudo systemctl restart lottery
> ```

> 📦 **交付包是自包含的**：开奖历史数据包（`data/backups/lottery-backup*.zip`，
> 3.8 万期）就在包里 —— 解包即到位，初始化向导第 ④ 页会自动找到并导入，
> 不用再单独 scp 一次数据文件。
> 包名里带 git 短 SHA（`lottery-up-<日期>-<sha>.tar.gz`）：同名不同版是
> 最容易踩的坑，核对版本一律用 `sha256sum`。

> ⚠ **服务由 systemd 托管后，不要再手动 `npm run start`** —— 实例已经在跑，
> 手动再起一个会撞端口（`EADDRINUSE`）。要看日志用
> `journalctl -u lottery -f`，要重启用 `sudo systemctl restart lottery`。
> 应用端口固定 **6660**（dev / nginx upstream / systemd 单元三处一致）。

### 用宝塔面板的 NodeJS 项目部署（不用 systemd）

宝塔的「NodeJS 项目」自己拉起 `npm run start`，所以**不要**再装 systemd 单元
（两个守护进程会抢同一个端口）。

```bash
# 1. 解包 + 覆盖应用目录
cd /www/lottery && tar -xzf lottery-up-20261213-dbc656c.tar.gz && cp -a Up/. . && rm -rf Up
# 交付包是**自包含**的：开奖历史数据包就在包内的 data/backups/ 里，
# 解包即到位，第 ④ 页会自动找到并导入（不用另外 scp）。
chown -R lottery:lottery /www/lottery

# 2. 装依赖 + 构建（纯 JS 后端：0 漏洞、少 390MB）
rm -rf node_modules && sudo -u lottery npm ci --omit=optional
sudo -u lottery npm run build

# 2b. 可选：装原生训练后端（训练快 3 倍；需要能连 storage.googleapis.com，
#     连不上就用脚本的代理/镜像/本地包模式，见「两种训练后端」一节）
sudo -u lottery bash scripts/install-tfjs-node.sh

# 3. 纯 JS 后端要手动开训练开关（install-systemd.sh 在这里用不上）
grep -q LOTTERY_ALLOW_SLOW_TRAINING .env || echo "LOTTERY_ALLOW_SLOW_TRAINING=1" >> .env

# 4. 换掉可能公开的密钥（.env.example 的占位串长 40 ≥ 32，会被当合法密钥）
sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -base64 48)|" /www/lottery/.env
chmod 600 /www/lottery/.env
```

宝塔「NodeJS 项目」里的配置：

| 项 | 值 | 原因 |
|---|---|---|
| 项目目录 | `/www/lottery` | |
| 启动选项 | `npm run start` | |
| 端口 | `6660` | 与 nginx upstream 一致 |
| 环境变量 | `NODE_ENV=production`、`NEXT_TELEMETRY_DISABLED=1` | |
| 运行用户 | `lottery` | 与 `sudo -u lottery npm ci` 一致，否则文件属主会乱 |

> ⚠ **不要设 `PORT`** —— 宝塔的 `-p 6660` 会覆盖 `PORT`，两者不一致时行为
> 取决于启动顺序，最坏情况监听到 3000（和服务器上另一个服务撞端口）。
> ⚠ **不要设 `LOTTERY_ENV_FILE`** —— 让它用默认（应用目录下的 `.env`），
> 否则初始化向导会把配置写到别的地方去。
> ⚠ 纯 JS 后端还要在 `.env` 里加 `LOTTERY_ALLOW_SLOW_TRAINING=1`，
> 否则训练脚本会直接拒绝（退出码 2）。

### 服务器端的两个硬性前提

> 部署命令统一是 **`npm ci --omit=optional`**：跳过 `better-sqlite3`
> （只被一次性迁移脚本 scripts/migrate-sqlite-to-mysql.ts 用的旧库工具，
> 服务器上用不到，省 12 MB，也免得它在没有预编译包时去现场编译）。

1. **默认就是纯 JS 后端** —— `@tensorflow/tfjs-node`（原生训练后端）**不在依赖里**了。

   实测数据（同机同数据，Linux）：

   | | 原生（tfjs-node） | 纯 JS（tfjs） |
   |---|---|---|
   | 训练 100 轮 × 8 彩种串行 | 4.1 小时 | 12.7 小时（慢 3.1 倍） |
   | **单次推理**（用户每次预测） | 55.3 ms | **9.9 ms**（快 5.6 倍） |
   | 依赖树漏洞 | 5（1 high + 4 moderate，全在安装期工具链） | **0** |
   | 服务器磁盘 | **+390 MB** | 0 |
   | 额外下载 | 30–44 MB，来自 `storage.googleapis.com`（国内常失败） | 无 |

   关键取舍：**推理是每天都在发生的高频操作**（纯 JS 更快），训练是每周一次的
   低频任务（慢 8.6 小时无所谓，反正「完整重训」本来就跑一整夜）。

   顺带解决了一个隐患：原生 binding 要从 `storage.googleapis.com` 下载，
   国内服务器经常失败，而它是 optional 依赖 —— **失败是静默的**
   （`npm ci` 显示一切正常，训练悄悄退回纯 JS，你根本不知道为什么慢）。

   **想换回原生后端**（机器能连 Google CDN、且更看重训练速度）时：
   ```bash
   npm i @tensorflow/tfjs-node@^4.22.0 --no-save
   ```
   并把配置里的 `LOTTERY_ALLOW_SLOW_TRAINING=1` 去掉。

   > 用了纯 JS 后端就要开训练开关（否则训练脚本会拒绝，退出码 2）：
   > 在配置文件里加一行
   >
   > ```
   > LOTTERY_ALLOW_SLOW_TRAINING=1
   > ```
   >
   > 它是进程级环境变量，后台按钮 spawn 出来的训练子进程会继承它，
   > 所以「手动训练」与「计划训练」两条路径都放行。

   `src/types/tfjs-node.d.ts` 保留着 —— 手动装了原生后端时类型检查照样过。

2. **`next build` 不需要数据库。** 读实时开奖数据的页面（`/game` 等）都标了
   `export const dynamic = 'force-dynamic'`，构建期不会查库。数据库连接只在
   **运行期**需要——也就是说部署顺序可以是「先构建、后初始化」：
   `npm ci` → `npm run build` → 配配置文件 → 建库 → 启动 → 首次访问 `/setup`。
   （配置里**不必**先有 MYSQL_*：连接参数是懒加载的，缺了不会让应用起不来 ——
   第 ① 页正是用来填它们的；只有真正发起查询时才会因缺参数失败。）

   > **服务器上的 build 不做类型检查**（`next.config.ts` 里
   > `typescript.ignoreBuildErrors: true`）。
   >
   > 原因：TypeScript 7 是原生（Go）实现，它的平台二进制
   > （`@typescript/typescript-linux-x64` 等）也是 **optionalDependencies** ——
   > `npm ci --omit=optional` 会把它们一起跳过，于是构建期跑 tsc 时报
   > 「Unable to resolve @typescript/typescript-linux-x64」，**整个 build 失败**。
   >
   > 类型检查本来就该在**本地**做：交付包的质量门禁
   > （`scripts/copy-to-up.py`）已经跑过 `npx tsc --noEmit`（TS 7 原生实现，
   > 2.4 秒）+ 全量单测 + build。服务器只负责运行、不做验证 ——
   > 这也是本项目一贯的原则。
   >
   > 只跳过**类型错误**；真正的编译错误（语法、模块解析失败）仍然会让 build 失败。

> 打包前请确保本机**没有**跑着本项目的 `next dev`：Next 16 不允许同一目录
> 并存两个 dev server，会让 `test/auth/e2e.test.ts` 起不来并让门禁失败。

### 两种训练后端：原生 vs 纯 JS

系统**两种都支持**，运行时自动选：

| 后端 | 装法 | 训练速度 | 推理速度 | 依赖体积 |
|---|---|---|---|---|
| **原生**（tfjs-node） | 额外装一次（见下） | **快 3 倍**（100 轮约 30 分钟/彩种） | 55 ms | +390 MB |
| **纯 JS**（NodeJS 版） | 默认就是 | 慢 3 倍（100 轮约 95 分钟/彩种） | **快 5.6 倍**（9.9 ms） | 0 |

**默认是纯 JS** —— 少 390 MB 依赖、少一批安装期漏洞、不依赖
`storage.googleapis.com`（国内常失败）。原生后端是 optional 的，
**装不上就静默退回纯 JS** —— 所以你在训练日志里第一行就能看到用的是哪个。

**想换成原生**（训练时间敏感时）—— 用交付包里自带的安装脚本：

```bash
cd /www/lottery
sudo -u lottery bash scripts/install-tfjs-node.sh
# 重启应用（训练子进程才认得到新依赖）
sudo systemctl restart lottery
```

脚本做四件事，每一步都有明确输出：

1. `npm i --no-save --ignore-scripts @tensorflow/tfjs-node@4.22.0`
   （**不跑包自带的 install 脚本** —— 它会自己去下载，失败是静默的）；
2. 下载并摆放 libtensorflow 动态库（约 107 MB）到
   `node_modules/@tensorflow/tfjs-node/deps/lib/`；
3. 下载并摆放 N-API 预编译 addon（约 32 KB）到
   `node_modules/@tensorflow/tfjs-node/lib/napi-v8/`；
4. 跑一次真探针（加载原生后端 + 跑 `tf.eye(2)`），打印
   `OK backend=tensorflow` 或 `FAIL + 原因`。

服务器连不上 `storage.googleapis.com` 时，脚本有三种走法：

```bash
# ① 有代理
TFJS_NODE_PROXY=http://127.0.0.1:7890 sudo -u lottery bash scripts/install-tfjs-node.sh

# ② 有自建镜像（目录结构与 storage.googleapis.com 一致即可）
TFJS_NODE_MIRROR=https://mirror.example.com/ sudo -u lottery bash scripts/install-tfjs-node.sh

# ③ 在能上网的机器上先下载好，拷到服务器再本地安装
#    下载命令（两样都要）：
#      https://storage.googleapis.com/tensorflow/libtensorflow/libtensorflow-cpu-linux-x86_64-2.9.1.tar.gz
#      https://storage.googleapis.com/tf-builds/pre-built-binary/napi-v8/4.22.0/CPU-linux-4.22.0.tar.gz
TFJS_NODE_LIB_TARBALL=/tmp/libtensorflow.tar.gz \
TFJS_NODE_ADDON_TARBALL=/tmp/addon.tar.gz \
sudo -u lottery bash scripts/install-tfjs-node.sh
```

- 装上之后训练日志会打「TensorFlow 后端：tfjs-node（原生）」，
  `/admin/train` 的「训练后端」一栏也会显示「原生（tfjs-node）可用」
- ⚠ **与 `npm ci` 互斥，顺序不能反**：`npm ci` 会把整个 `node_modules` 删掉重装，
  手动装的 `@tensorflow/tfjs-node` 会被一起清掉。
  - 装了 tfjs-node 之后 → **不要再跑 `npm ci`**（除非 `package.json` /
    `package-lock.json` 变了 —— 本项目的交付包没变过），跑了就得重跑一次
    安装脚本（还要重新下 140 MB）；
  - 要重装依赖 → 顺序必须是 `npm ci` **先**、装 tfjs-node **后**：
    ```bash
    sudo -u lottery npm ci --omit=optional \
      && sudo -u lottery bash scripts/install-tfjs-node.sh
    ```
  - `npm i --no-save` **不会**改写 `package.json` / `package-lock.json`
    （npm 11 实测），所以 `npm ci` 本身不会因此报「lock 与 package.json 不同步」。

### 原生后端「装了却用不了」

`@tensorflow/tfjs-node` 的原生 binding 要么下不下来（服务器连不上
`storage.googleapis.com`，postinstall 静默失败），要么与当前 Node 版本
ABI / glibc 不匹配 —— 这两种情况下**包在、加载却失败**，
`loadTf()` 会静默退回纯 JS。

判断当前到底用哪个后端（两条路，二选一）：

```bash
# 1) 命令行探一次：成功打印 OK backend=tensorflow，失败打印 FAIL + 原因
cd /www/lottery
sudo -u lottery node -e "import('@tensorflow/tfjs-node').then(()=>console.log('OK')).catch(e=>console.log('FAIL:',e.message))" 2>&1 | tail -5

# 2) 或者直接看 /admin/train 页面：「训练后端」那一栏会显示
#    原生可用 / 包在但加载失败（带原因）/ 纯 JS
```

常见报错与处理：

| 报错关键词 | 原因 | 处理 |
|---|---|---|
| `Cannot find module '.../tfjs_binding.node'` | addon 没下载/没摆对 | 跑 `scripts/install-tfjs-node.sh`（它会检查并补齐） |
| `libtensorflow.so.2: cannot open shared object file` | 动态库没摆对 | 同上；脚本会把 `deps/lib/` 补齐 |
| `libstdc++.so.6: cannot open shared object file` | 缺运行时库 | `apt-get install -y libstdc++6` |
| `NODE_MODULE_VERSION` / `compiled against a different Node.js version` | 与 Node 版本 ABI 不匹配 | 换 Node 20/22，或换 tfjs-node 版本 |
| `GLIBC_2.xx not found` | 系统 glibc 太老 | 只能用纯 JS |
| `JavaScript heap out of memory` | 内存不够（原生后端要 1–2 GB） | 加内存，或用纯 JS |

> 注：`tfjs-node` 4.22 的发布产物有个打包 bug（把 tfjs-core 的 util 当成
> Node 内置 util），不补 `util.isNullOrUndefined` 会在 `tf.eye(2)` 这类算子上
> 报 `isNullOrUndefined is not a function`。
> **应用侧已经补了**（`src/lib/predict/tf.ts` 的 `patchNodeUtil`），
> 所以应用与训练脚本不受影响；上面的探针命令请用安装脚本里的版本
> （`scripts/install-tfjs-node.sh` 里的探针已包含这个补丁）。

纯 JS 后端训练功能完全一致（慢约 3 倍）：在配置文件里加
`LOTTERY_ALLOW_SLOW_TRAINING=1` 后重启即可放行。

**原生后端起不来时**（老 glibc / CPU 指令不支持 / 跟别的库抢线程），
它会自动退回纯 JS，并把原因写进训练日志。想**强制只用纯 JS**：

```bash
echo "LOTTERY_FORCE_PURE_JS=1" >> /www/lottery/.env   # 重启应用生效
```

> ⚠ 这个开关是**进程级**的，训练子进程会继承它 ——
> 设了它就等于**同时禁掉了原生训练**（训练会按纯 JS 走，还要另外加
> `LOTTERY_ALLOW_SLOW_TRAINING=1` 才不会被拒）。
> 「训练用原生、推理用纯 JS」目前做不到（同一个进程只有一份 TensorFlow 运行时），
> 不过两者的差距很小：推理 55 ms vs 10 ms，对页面来说都无感。

后台「模型训练」页顶部会显示当前用的是哪种后端、怎么切换 ✓。

### ⚠ 依赖安全：不要在服务器上跑 `npm audit fix`

**`npm audit fix` 会把 `@tensorflow/tfjs-node` 降级到 0.1.11**（2019 年的版本）：

```
Will install @tensorflow/tfjs-node@0.1.11, which is a breaking change
```

npm 为了消掉 `tar` 的公告，会认为「降级 tfjs-node」是修复手段 —— 结果是
**原生训练后端直接废掉**，训练退回纯 JS（慢一个数量级），而且不报错。
`npm audit fix --force` 更危险。

**要升级依赖就在本地改 `package.json` → 跑完整门禁 → 重新打包**，别在服务器上修。

### 依赖安全现状（`npm audit`）

| 级别 | 数量 | 说明 |
| --- | --- | --- |
| critical | 0 | — |
| high | 1 | `tar` —— 见下 |
| moderate | 4 | `rimraf` / `glob` / `@mapbox/node-pre-gyp` / `@tensorflow/tfjs-node` —— 见下 |

已修（都是真的会影响运行时的）：

- `next` 16.3.0 → **16.5.1**：critical —— 未认证远程代码执行
  （Image Optimization 的 AVIF/SVG、`use cache`、Server Actions），16.0.0–16.4.4 全中
- `cross-spawn` → 7.1.2（override）：critical —— Windows 命令注入，
  经 `@modelcontextprotocol/sdk` 引入，**是生产依赖**
- `source-map-js` → 1.3.0、`brace-expansion` → 1.1.22、`adm-zip` → 0.6.1（override）
- `tar` 6.2.1 → 7.5.24（override）：critical —— 归档路径穿越 / 解压 DoS
- `react` / `react-dom` → 19.3.1、`mysql2` → 3.26.6、`iron-session` → 9.1.1、
  `nodemailer` → 10.6.6、`pdfjs-dist` → 6.5.438、`recharts` → 3.11.3、
  `vitest` → 5.1.2（critical RCE）、`typescript` → 7.0.2（原生实现，类型检查快 9 倍）

**故意没修的 5 个 —— 全部同一条链，都在 `npm install` 的安装期，运行期不可达**：

`@tensorflow/tfjs-node` → `@mapbox/node-pre-gyp` → `rimraf` / `glob` / `tar`

- `rimraf` 升不了：tfjs-node 的 `scripts/install.js` 里是
  `const rimrafPromise = util.promisify(rimraf)` —— 要求 rimraf 必须是**函数**；
  rimraf 4 的 CJS 导出是对象，`util.promisify` 直接抛 TypeError，
  **原生训练后端根本装不上**。rimraf 3.0.2 是最后一个函数式版本，
  恰好落在漏洞区间里。
- `tar` 剩下的公告要 tar 8 才彻底修，但 **tar 8 改了 API**：
  `tar.extract()` 在 tar 6/7 返回 Writable 流（可以 pipe），tar 8 返回 Promise ——
  tfjs-node 解 libtensorflow 用的正是 `pipe(response, tar.extract(...))`，
  换 tar 8 会让安装脚本失败。所以停在 tar 7.5.24（API 兼容，且修掉了 critical）。

拿「安装期的 5 个 moderate/high」换「服务器上原生训练后端可用」，这个取舍是有意的：
训练慢一个数量级是**每天都在发生**的成本，而那几个公告只在 `npm install`
解包第三方预编译文件时才有暴露面。

## 前置条件

- Ubuntu 22.04+ / Debian 12+（任意 systemd + Node 22+ 发行版）
- Node.js **22.9+**（`npm run seed / migrate:schema / backup:export` 用的
  `tsx --env-file-if-exists=…` 这个 flag 是 v22.9 / v20.18 才加的；
  更老的 Node 上那几个脚本会直接报 `bad option`）
- nginx（可选，用于 TLS）
- 一个非 root 用户 `lottery`，主目录 `/opt/lottery`
- 数据目录 `/var/lib/lottery/`
- MySQL 5.7+（推荐 8.0；见下方「MySQL 部署」）

## 安装

### 1. 克隆代码

```bash
sudo -u lottery git clone <repo-url> /opt/lottery
cd /opt/lottery
sudo -u lottery npm ci --omit=optional
```

### 2. 配置环境变量

> **配置文件在 `/var/lib/lottery/lottery.env`，不在 `/opt/lottery`。**
> 因为 `ProtectSystem=strict` 会把应用目录整个挂成只读，而初始化向导第 ① 页
> 需要把数据库连接**写回**配置文件；systemd 的 `ReadWritePaths=` 对单个文件
> 不生效（只 bind mount、不重挂 rw，实测写 `.env` 报 EROFS），只有目录才行。
> `/var/lib/lottery` 已经是可写目录（原始数据也在那），所以配置放那儿。

```bash
sudo mkdir -p /var/lib/lottery
sudo cp .env.example /var/lib/lottery/lottery.env
sudo chown lottery:lottery /var/lib/lottery/lottery.env
sudo nano /var/lib/lottery/lottery.env
sudo chmod 600 /var/lib/lottery/lottery.env
```

配置文件必须包含：

```bash
NODE_ENV=production
PORT=6660
DATA_DIR=/var/lib/lottery
SESSION_SECRET=<openssl rand -base64 48>   # ≥32 字节
LOTTERY_RAW_ROOT=/var/lib/lottery/raw
# MySQL（详见下方「MySQL 部署」）
MYSQL_HOST=...
MYSQL_PORT=3306
MYSQL_USER=lottery
MYSQL_PASSWORD=...
MYSQL_DATABASE=lottery
MYSQL_POOL_SIZE=10

# 以下都是可选项，默认值即生产推荐值：

# 初始化口令（/setup 第 ① 页要输入的「带外口令」）。
# 不设时首次打开 /setup 会自动生成一个十六进制口令，写进 data/setup-token
# （权限 600）并打印在启动日志里；初始化成功后自动作废。
# SETUP_TOKEN=...

# 已初始化后确需重新配置数据库：只在「标记还在、库连不上」的死胡同里用。
# 手工设成 1 并重启 → 向导第 ① 页允许改写 MYSQL_*，写成功后本标记自动清除。
# 平时**不要**留着它。
# LOTTERY_ALLOW_REINIT=1

# 关闭「信任反向代理写入的客户端 IP 头」。
# 默认信任（部署形态是 nginx → 6660，X-Real-IP 由 nginx 覆盖写入）。
# 只有把 6660 直接暴露到公网时才需要设 0 —— 那时这两个头谁都能伪造，
# 登录限流与审计日志的 IP 就都没意义了。
# LOTTERY_TRUST_PROXY=0
```

生成 `SESSION_SECRET`：

```bash
openssl rand -base64 48
```

> ⚠ **不要在值后面写行尾注释**（`MYSQL_HOST=1.2.3.4 # 生产库`）。
> systemd 的 `EnvironmentFile` 解析器**不剥离行尾注释**，会把整段当成值 ——
> 结果是数据库地址变成 `1.2.3.4 # 生产库`，连接报「unknown host」。
> 注释必须单独占一行（`.env.example` 已经按这个规则写）。
>
> 同一份配置会被**四个解析器**读，格式必须四方一致：
> | 解析器 | 谁在用 |
> |---|---|
> | Next.js 的 dotenv 16.x | `next start` / `next dev` 加载 `.env` |
> | systemd 的 `EnvironmentFile=` | systemd 单元注入环境变量 |
> | `src/lib/db/setup-config.ts` 的 `parseEnvFile` | 应用自己读配置（兜底） |
> | `src/lib/mcp/load-env.ts` 的 `parseEnvContent` | 命令行脚本（已复用上面那个） |
>
> ⚠ 因为第一个解析器（Next 的 dotenv）**会在 `next start` 时把 `.env` 注入
> `process.env`**，所以「本地做初始化演练」时只设 `LOTTERY_ENV_FILE` 是不够的：
> 向导第 ① 页预填的会是你项目根 `.env` 里的那套库，一点「继续」就把生产库
> 改写了（实测踩过：演练账号被建进了生产库）。演练必须**显式设置**
> `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` —— dotenv 不覆盖已存在的环境变量，
> 显式值优先，这样向导预填与写入都是隔离库。
>
> **写入时值一律加引号**（`formatEnvValue`），规则如下（实测得出，不是猜的）：
>
> | 值里含 | 写成 | 为什么 |
> |---|---|---|
> | 什么都没有 | `'value'` | 单引号在 dotenv 与 systemd 里都是**纯字面量** |
> | 空格 / `#` / `"` / `\` | `'value'` | 同上（单引号里全是字面量） |
> | `$` | `"pa\$ss"` | ⚠ **单引号挡不住 dotenv-expand 的展开**：实测 `K='pa$ss'` 被 Next.js 读成 **`pa`**（`$ss` 被当成变量展开成空串）→ 「写 A 读成 B」→ 连不上库。`\$` 是 dotenv 与 systemd 都认的转义 |
> | 换行 / 单引号 | `"a\nb"` / `"a'b"` | 单引号装不下这两种内容 → 退双引号（只转义 `\n` `\r` `\$`） |
> | `$` 或换行或单引号 **且**还有 `"` 或 `\` | **写不了** | 双引号形式里 dotenv **不解** `\"` 与 `\\`（systemd 解）→ 两边读出的值必然不同。向导会直接报错，请改用宝塔「环境变量」传 `MYSQL_PASSWORD` |
>
> 为什么用单引号：实测 **dotenv 与 systemd 对 `\"` `\\` 的转义规则相反**
> （dotenv 只解 `\n` `\r`，systemd 还解 `\"` `\\` `\t`）——
> 而**单引号在两边都是纯字面量** → 引号内的空格、`#`、反斜杠、制表符都原样保留。
>
> 手写配置时也建议照上面的表：`MYSQL_PASSWORD='my #pass'`；
> 含 `$` 的密码要写成 `MYSQL_PASSWORD="pa\$ss"`。
>
> 应用自己的 `parseEnvFile` 已经**逐条与真正的 dotenv 对照过**
> （`test/setup/env-dotenv-parity.test.ts`，30 组用例对着 `@next/env` 跑）——
> 两边读出的键值对必须一模一样，否则就会出现「页面显示 A、实际连库用 B」。

> 💡 本地开发时配置仍在项目根目录的 `.env`（`LOTTERY_ENV_FILE` 没设时的默认值）。

### 3. 初始化数据目录

```bash
sudo mkdir -p /var/lib/lottery/raw
sudo chown -R lottery:lottery /var/lib/lottery
```

采集存档与任务日志的根目录由 `.env` 里的 `LOTTERY_RAW_ROOT=/var/lib/lottery/raw`
决定 —— **所有读写端都认它**（写入：采集存档、任务日志、训练日志；读取：后台
「采集存档」列表、「日志文件浏览」、日志流）。这个目录独立于应用目录，重新部署
不会丢数据。

> 早先只有后台「采集存档」列表认这个变量，写入端写死相对路径 `data/raw`，
> 服务器上写入和读取会落到两个目录：存档列表永远是空的，日志还会被写进
> 应用目录（重新部署就没了）。现在统一到 `src/lib/paths.ts` 一处解析。

模型文件不进这个目录：它们放在**部署目录**的 `data/models/`（后台「模型迁移」
导入，程序按需创建），与 `.env` 的 `DATA_DIR` 无关。

### 4. 配置 MySQL

详见下方「[MySQL 部署](#mysql-部署)」小节。建库、建用户、跑迁移脚本、确认
行数后再继续。

### 5. 构建

```bash
# 把配置读进构建环境（配置文件不在项目根目录，Next 不会自动加载它）
set -a && . /var/lib/lottery/lottery.env && set +a
sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
sudo -u lottery bash scripts/verify-standalone.sh   # 部署自检（见下方说明）
```

> 🤖 不想手敲这四行就用 `sudo bash scripts/deploy.sh <包路径>`：它会自己
> 停服务 → 备份旧构建 → 解包 → 构建 → 拷 static → 自检 → 启动 → 复检，
> **任何一步不过就自动回滚**到上一个构建（`.next.prev`）。

产物在 `.next/standalone/`，自带 `server.js`。

> ⚠ **第三步（cp static）漏了 = 整站白屏**，而且报错完全看不出原因：
> 页面 HTML 能正常返回，但引用的每个 JS chunk 都取不到（500 / MIME `text/plain`），
> 浏览器报 `ChunkLoadError: Failed to load chunk …`，后台所有页面一起挂。
> 官方文档也写明 standalone 产物**默认不含** `.next/static`：
> 「does not copy the public or .next/static folders by default」。
>
> 所以每次部署后都跑一次 `scripts/verify-standalone.sh`：它会核对
> static 是否拷全、BUILD_ID 是否与本次 build 一致，并直接请求一个线上 chunk
> 看是不是 200 —— 有问题会直接指出差在哪，不用等浏览器报错。

> 第一行是 `set -a && . 文件 && set +a`：把配置文件里的变量导出到当前 shell，
> 构建期的 `next build` 才能看到 `SESSION_SECRET` 等。配置文件不在项目根目录
> （Next 只会自动加载项目根的 `.env`），所以得手动导一次。**这一步是可选的** ——
> 构建本身不查库、不需要数据库连接；但缺了它，构建期渲染的静态页如果碰会话
> 会报 `SESSION_SECRET must be ≥ 32 bytes`。

> **必须执行第二条 `cp`。** Next.js standalone 默认*不*把 `.next/static/`
> 复制进 `.next/standalone/`（官方设计是让 CDN 托管这些静态资源）。
> 少了这一步，页面 HTML 能返回 200，但所有 CSS/JS chunk 会 404 —
> 结果是无样式、未 hydrate 的页面。本项目没有 `public/` 目录，
> 所以只需要复制 `static`。每次重新 build 后都要重复这一步。

> **不要在 dev server 运行时 build。** 两者共用 `.next/`，dev 生成的
> `.next/dev/types/*.d.ts` 会被 build 的类型检查读到，构建会报一堆
> `TS1109: Expression expected` 然后失败。打包脚本
> （`scripts/copy-to-up.py`）检测到 dev server 在跑会直接拒绝打包，
> 就是为了避免这个坑。

> **node 路径**：单元里的 `ExecStart=/usr/bin/node …` 是 apt 装 node 时的路径。
> 如果 node 是用 **nvm** 装的（`/home/<用户>/.nvm/versions/node/…`），这个路径
> 不存在，服务会报 `Command /usr/bin/node is not executable`。
> `scripts/install-systemd.sh` 会按当前 shell 里实际的 `node` 绝对路径自动改写
> 这一行；手动装单元的话，把 `ExecStart` 里的路径改成 `command -v node` 的输出。

构建产物的体积：`.next/standalone/` 里 `node_modules` 占大头（约 280 MB，
standalone 会把运行时依赖复制进去）。`data/`（采集存档、模型、备份）、
`test/`（测试夹具）、`Up/`（交付包目录）**不**进产物 —— 这是
`next.config.ts` 里 `outputFileTracingExcludes` 显式排除的：不排除的话，
本地构建会把几十 MB 的 `data/raw` 复制进产物，服务器每次重新构建都再胀一圈。
这三个目录都是运行时状态（模型靠「模型迁移 ZIP」导入，其余由程序自建），
排除后不影响运行。

### 6. 安装 systemd 服务

```bash
sudo scripts/install-systemd.sh
```

**用这个脚本装，不要手工 `cp deploy/lottery.service /etc/systemd/system/`。**
单元模板里写的是默认路径 `/opt/lottery`，脚本会把它**整体改写成你实际的部署目录**
（`WorkingDirectory`、`ExecStart`、`ReadWritePaths` 三处一起改）—— 应用装在
`/www/lottery`、`/srv/lottery` 等任何位置都能用。手工 cp 的话路径全是错的，
症状是「服务起不来」或「起来了但一写文件就 EROFS」。

脚本另外会做三件事：按 `nproc` 换算 `CPUQuota`（核数 × 90%）、按
`command -v node` 改写 `ExecStart` 里的 node 路径、创建并授权 `data/` 目录
（`ReadWritePaths` 指向的目录必须存在，否则 systemd 会直接拒绝启动）。

单元里 `ProtectSystem=strict` 会把应用目录变成只读，但**模型导入**
（后台「模型迁移」）和**定时备份归档**都要往 `<cwd>/data/` 写文件，所以
`ReadWritePaths` 必须同时放开 `data/`：

```ini
ReadWritePaths=/var/lib/lottery /opt/lottery/data   # 路径随实际部署目录改写
```

少了这一条，导入模型会 EROFS 失败、备份归档也写不出来（服务本身照常启动，
只有这两个功能报错，容易漏掉）。

单元里另外固定了两件事：

```ini
Environment=PORT=6660        # 应用端口（standalone 不设就是 3000）
Environment=HOSTNAME=127.0.0.1 # 只绑回环，对外一律走 nginx
```

`HOSTNAME` 显式写死是有必要的：standalone 默认绑 `0.0.0.0`，而部分环境里
`HOSTNAME` 会被设成机器名，那样它会绑那个名字解析出来的地址、甚至直接启动失败。
改端口的话要**三处一起改**：本单元的 `PORT`、`package.json` 的
`"start": "next start -p 6660"`、`deploy/nginx.conf` 的 upstream。

### 7. 启动

```bash
sudo systemctl start lottery.service
sudo systemctl status lottery.service
sudo ss -ltnp | grep 6660      # 确认在监听
```

**不要手动跑 `npm run start`。** systemd 已经拉起了 `.next/standalone/server.js`，
手动再起一个会撞端口报 `EADDRINUSE`（生产端口是 6660，不是 3000）。

### 8. 初始化向导（`/setup`）

首次访问 `/setup` 走**四步**向导：

| 步 | 内容 | 落在哪 |
| --- | --- | --- |
| ① 数据库连接 | 主机 / 端口 / 用户名 / 密码 / 库名 / 连接池大小 | 配置文件（只改 `MYSQL_*` 这几行） |
| ② 管理员账号 | 邮箱 + 密码（≥8 位），建立会话 | `users` |
| ③ 网站名称 | 网站名 + 一句话介绍 | `settings.site` |
| ④ 初始化与 seeds | 播种 + **导入开奖历史**，并给出结果摘要 | 全部 16 张表 |

**第 ① 步会做三件事**（都是为了「第一次部署能一路走通」）：

1. **建表**（`ensureSchema`，16 张表）。必须在第 ① 步做 —— 第 ② 步要写 `users`、
   第 ③ 步要写 `settings`，它们都需要表已经存在。
   早先把建表放在第 ④ 页，于是**空库上向导在第 ② 步就崩**
   （`Table 'xxx.users' doesn't exist`），根本走不到第 ④ 页。
   > 空库首次建表实测 **15–20 秒**（MySQL 建表 DDL 慢），属正常，别重复点。
2. **生成 `SESSION_SECRET`**（缺失时）。没有它 `sessionOptions()` 会抛 →
   `/admin/login` 直接 500，而且第 ② 页建管理员也会失败。
   生成后**同时**写进配置文件（重启仍有效）和 `process.env`（当前进程立刻生效，
   不用重启）。Next 只在启动时读一次 `.env`，只写文件是不够的。
3. **写 `MYSQL_*`** 到配置文件，并立刻重连生效（不用重启服务）。

> 空库上完整跑一遍的实测耗时：① 约 17 秒（建表）· ② 约 3 秒 · ④ 约 16 秒
> （导入 38,543 期 + 229,443 奖级 + 13,875 中奖地区）。
> nginx 默认 `proxy_read_timeout` 是 60 秒，都在范围内；超时了点「重新初始化」即可
> （建表与播种都是幂等的）。

### 8.1 「初始化完成」标记在 .env 里

第 ④ 页成功时，会往配置文件里写一行：

```
SETUP_COMPLETED=true
```

**这行是「站点放行」的开关**：代理（proxy）读它来决定放不放行 ——
标记不在，整个站点（除 `/setup`、`/admin/login`、`/api/*` 与静态资源外）
一律 302 到 `/setup`。

> 为什么守卫的判据是「向导走没走完」而不是「数据库配没配」：
> 后者只要 `.env` 里填了 `MYSQL_*` 就放行 —— 哪怕种子数据一行都没写、
> 彩种元数据一条都没有、历史数据一期没导。用户会进到一个**空站点**，
> 页面上却像是部署成功了（实测踩过：填完连接参数就进了首页，初始化其实
> 根本没走完）。
>
> `/admin/login` 豁免：它是**并列的初始化入口** —— 登录页上的开放注册让首个
> 账号自动成为管理员。豁免它这条路才走得通（注册完会被弹回 `/setup`，
> 把向导走完即可，种子与历史数据也就补上了）。

**为什么不用「users 表里有没有人」当判据**：向导第 ② 页自己就要创建管理员账号 ——
用户一建出来，「有用户了」就成立，于是页面立刻判定「已完成初始化」把人踢去
登录页，第 ③、④ 页永远走不到；再点一次则提示「系统已完成初始化」。
（这两个症状实测都出现过。）

**为什么放在 .env 而不是数据库**：判定**不依赖数据库** —— MySQL 正在重启时
`/setup` 照样能打开并给出正确提示，而不是一个看不懂的报错。

> ⚠ **这行必须写得进去**：标记写不进去 = 站点永远停在 `/setup`（后台进不去）。
> 第 ④ 页会明确提示「标记没能写进配置文件，请把配置文件改成运行用户可写」。
> 配置文件不可写时（比如挂成了只读），站点会一直停在向导上 —— 这是刻意的：
> 总比放一个人进来、却什么数据都没有强。

> **重做初始化**（比如清库重来）时，记得把配置文件里这行删掉，
> 否则 `/setup` 会直接把你送去登录页：
> ```bash
> sed -i '/^SETUP_COMPLETED=/d' /path/to/lottery.env
> ```

### 8.1 把开奖历史作为种子灌进去

种子只写彩种元数据与默认设置，**不含开奖历史**（3.8 万期）。想让新服务器一步到位，
把导出的备份 ZIP 放进**约定的种子目录**，第 ④ 页会自动发现并导入：

```bash
# 本地导出（一次性）
npm run backup:export -- data/backups/lottery-history.zip

# 传到服务器，放在约定目录（任选其一）
sudo mkdir -p /var/lib/lottery/seed
sudo cp lottery-history.zip /var/lib/lottery/seed/
sudo chown lottery:lottery /var/lib/lottery/seed/lottery-history.zip
```

约定目录按顺序找：`$LOTTERY_SEED_DIR` → `/var/lib/lottery/seed` →
`<应用目录>/seed-data` → `<应用目录>/data/seed` → `<应用目录>/data/backups` →
`<应用目录>`；只认 `lottery-backup*.zip|json`。

> ⚠ 最后两个是**应用自己写备份归档的地方**和**应用目录本身** ——
> `data/backups` 是 `npm run backup:export` 的默认输出目录、定时备份的归档目录，
> 而「把 ZIP scp 到 /www/lottery」是部署时最常见的动作。
> 早先这两个都不在搜索路径里 → 向导第 ④ 页一个数据包都找不到，
> 初始化「成功」了却没导入任何历史数据（实测踩过）。
>
> ⚠ **文件名必须以 `lottery-backup` 开头**（后缀 `.zip` / `.json`，大小写不敏感）。
> 名字不对的话页面会**把不匹配的文件名列出来**（`backup.zip`、`lottery-history.json`
> 这类），不用再猜。

找不到就跳过这一步（不影响结构种子），事后也能在后台「备份与迁移」手动上传。
**页面上会明确写出「没有找到历史数据包」+ 每个目录的探查结果**
（目录不存在 / 目录在但没有匹配文件 / 文件名不匹配的是哪些）—— 不再静默跳过。

导入只补**缺失期号**、不覆盖已有数据，所以重复点「重新初始化」是安全的
（第二次导入 0 期、跳过全部）。实测：空库导入 38,543 期 + 229,443 条奖级
约 **14 秒**（页面上有进度条：当前在做什么、百分之多少、已用时几秒）。

三件事需要知道：

- **配置只有一份**。第 ① 页写的是 `/var/lib/lottery/lottery.env`
  （systemd 单元里是 `EnvironmentFile=/var/lib/lottery/lottery.env`，同一份文件）：
  只替换 `MYSQL_*` 这几个键，`SESSION_SECRET` 等原样保留；权限 600。
  **当前进程立刻生效**（连接池懒创建 + 可重置，不用重启服务），下次重启由
  systemd 读同一份文件。
- **优先级**：进程内覆盖（向导刚写的）> 进程环境变量 > 配置文件。
  进程环境变量优先，是因为 systemd 的 `EnvironmentFile` 已经在启动时读了
  那个文件；直接 `node .next/standalone/server.js` 启动（standalone 不会自动读
  文件）时，才由运行时去读。第 ① 页顶部会显示**当前生效的来源**，
  免得改了文件却不生效。
- **第 ④ 页是幂等的**：建表（缺表补表 / 缺列补列 / 缺索引补索引）、播种（彩种
  元数据、默认设置、采集与训练计划）与历史数据导入（只补缺失期号）重复执行
  都不会破坏已有数据。

第 ① 页要写配置文件，所以 systemd 单元里有两处配套设置（`deploy/lottery.service`）：

```ini
EnvironmentFile=/var/lib/lottery/lottery.env
Environment=LOTTERY_ENV_FILE=/var/lib/lottery/lottery.env
ReadWritePaths=/var/lib/lottery /opt/lottery/data
```

- 配置文件必须在**可写目录**里。`ProtectSystem=strict` 让 `/opt/lottery` 只读；
  `ReadWritePaths=` 对**单个文件**不生效（systemd 只 bind mount、不重挂 rw ——
  实测 systemd 255，写 `.env` 报 `Read-only file system`），只有目录才会被重挂
  成可写。所以配置放 `/var/lib/lottery`（本来就在可写列表里）。
- `LOTTERY_ENV_FILE` 把「向导写哪」和「systemd 读哪」钉成同一个文件。standalone
  的 `server.js` 会 `process.chdir(__dirname)`，不指过去的话向导会把配置写进
  `.next/standalone/.env` —— systemd 读不到，**重启就丢**。
- 父目录可写 → 写入走「临时文件 + rename」的原子替换；万一父目录不可写，
  应用会自动退化为「就地覆写」并在日志里记一笔。

> 三个坑，按出现顺序：
>
> 1. **配置文件必须存在**，否则 systemd 起不来：`EnvironmentFile=` 指向的文件
>    缺失会加载失败。`scripts/install-systemd.sh` 会在缺文件时从 `.env.example`
>    复制一份（600，属主 lottery）。
> 2. **`.env.local` 优先级高于 `.env`**（Next 的规则）。如果服务器上同时存在
>    `.env.local` 且里面有 `MYSQL_*`，第 ① 页写进配置文件的值会被它盖住 ——
>    遇到这种部署，两处一起改。
> 3. **构建产物里有一份 `.env` 副本**：Next 16 会把项目根目录的 `.env` 拷进
>    `.next/standalone/`（`next/dist/build/index.js` 里的固定行为）。它**不会**
>    被 standalone 运行时读取（运行时只认 systemd 的 `EnvironmentFile`），但确实
>    是第二份密钥副本 —— 权限随源文件（`copyFile` 保留 mode），别把 `.next/`
>    打进 tar 包到处传。生产上项目根目录**没有** `.env`（配置在
>    `/var/lib/lottery/`），所以产物里也不会有这份副本。

> **种子不含开奖历史**。第 ④ 页完成后，到「后台 → 备份与迁移」导入开奖数据 ZIP，
> 否则所有分析页都是空的。导入只补缺失期号，不覆盖已有数据。

> 网站名称会用于页面标题、后台侧栏、登录页、社交分享图与备份包说明。营销文案
> （「为什么选洛书数洛」那类）与配色**不随它变**。改完立刻生效 —— 首页与分享图
> 都是按请求渲染的（不烘焙在构建产物里）。

### 8. 配置 nginx（可选）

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

    # ⚠ 这个 location 只要写了任意一条 proxy_set_header，就**不再继承**
    # server/http 层的 proxy_set_header —— 上面那条 Connection '' 已经
    # 关掉了继承。所以这里必须把通用 location 里的那几条重新写一遍，
    # 否则 Host / X-Real-IP / X-Forwarded-For / X-Forwarded-Proto 全部丢失：
    #   · Host 变成 $proxy_host（127.0.0.1:3000）→ Next 生成的绝对地址、日志全错；
    #   · 没有 X-Real-IP / X-Forwarded-For → 登录限流与审计日志的 IP 全是
    #     'unknown'，等于把「同一 IP 5 次失败就锁 5 分钟」白送；
    #   · 没有 X-Forwarded-Proto → 应用以为请求是 http，Secure cookie / 跳转都会错。
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

如果用 systemd 单元跑在非 3000 端口（例如 6660），把 `proxy_pass` 改成实际端口，
或直接引用 `upstream lottery_app`（与通用 `/` 同名）。

#### 安全响应头（由应用自己下发）

`next.config.ts` 的 `headers()` 会给**所有路径**加上：

| 响应头 | 值 | 作用 |
| --- | --- | --- |
| `X-Content-Type-Options` | `nosniff` | 阻止浏览器把导出的 CSV/日志当 HTML 执行 |
| `X-Frame-Options` / CSP `frame-ancestors` | `DENY` / `'none'` | 禁止被 iframe 嵌套（点击劫持） |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | 跨站跳转不泄露后台路径 |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` | 关掉用不到的浏览器能力 |
| `Content-Security-Policy` | `default-src 'self'` + 禁 `object` / 限 `connect-src` | 阻止加载第三方脚本、把数据外带 |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | 仅生产（HTTPS）下发 |

注意：

- CSP 用的是 `script-src 'self' 'unsafe-inline'`（而不是 nonce + `strict-dynamic`）：
  根布局有一段**必须在 hydration 前**执行的主题脚本，Next 自己是内联 bootstrap，
  nonce 方案要求全站动态渲染并给每段内联脚本打标，改造面大且漏一处就白屏。
  真正的收益（不许外域脚本、不许外带数据）已经靠 `default-src 'self'` +
  `connect-src 'self'` 拿到了。
- 反向代理**不要**覆盖/删除这些头（宝塔默认只追加自己的头，不冲突）。
- 浏览器调试面板里出现 CSP 报错时，先看是不是自己加了第三方统计脚本 ——
  那种脚本本来就该走 `/_next` 同源或直接放弃。

#### 健康检查 `/api/health`

```bash
curl -sS https://lottery.pudafo.com/api/health        # {"ok":true,"db":"ok","uptimeSeconds":1234}
```

- `200 + db=ok`：进程与数据库都正常；
- `200 + db=unconfigured`：还没走初始化向导（不算故障）；
- `503 + db=down`：进程活着但连不上 MySQL —— **应立刻排查**（连接参数、MySQL 是否在跑、磁盘满）。

返回体只有 `ok / db / uptimeSeconds`，不含数据库地址、版本号或错误原文（那些只写服务端日志）。
宝塔的「监控 → 健康检查」或 uptime 机器人直接盯这个 URL 即可。

## 首次访问

浏览器打开 `https://your.domain.example.com/admin`：

- 未登录 → 跳 `/admin/login`
- DB 无 user → 显示「注册」表单，首个账号自动成为管理员
- 提交 email + password（≥8 字符）→ 写 users 表 + 写 session cookie → 进 /admin
- 注册保持开放：后续账号均为普通成员，可在「用户管理」中调整角色

### 数据库结构版本

后台「系统状态」页会显示**数据库当前版本**与**程序期望版本**：

| 字段 | 含义 |
| --- | --- |
| 数据库当前版本 | `schema_migrations` 表里记录的最高版本（null = 还没记录过） |
| 程序期望版本 | 当前代码里的 `APP_SCHEMA_VERSION`（`src/lib/db/schema-version.ts`） |
| 状态 | 一致 / 数据库比程序旧（重启应用即可补齐） |

机制：

- 每次启动应用 → `ensureSchema()` 补齐结构（建表 / 补列 / 补索引，全幂等）
  → **成功后**把当前版本记进 `schema_migrations`（`INSERT IGNORE`，重启多少次都一行）
- 版本号用日期（`2026-12-13`）；同一天改了两次就加个字母（`2026-12-13b`）
- ⚠ **改了数据库结构就要抬 `APP_SCHEMA_VERSION`**（建表 / 加列 / 加索引 / 改默认值）。
  不抬号的话结构虽然被自动补上了，但版本页显示的还是旧号 —— 看不出「已经更新过了」

```sql
-- 想手工查
SELECT version, applied_at, note FROM schema_migrations ORDER BY version DESC;
```

### 启动时的自动初始化

进程启动时（`src/instrumentation.ts`）会依次做三件事，全部幂等，失败只记日志、
不阻塞服务：

1. **建表 / 补列 / 建索引**（`ensureSchema()`）—— **每次重启都会自动把数据库结构
   更新到当前版本**：缺表建表（`CREATE TABLE IF NOT EXISTS`）、缺列补列
   （查 `INFORMATION_SCHEMA.COLUMNS` 再 `ALTER TABLE ADD COLUMN`）、缺索引补索引。
   **不需要手工跑迁移** —— 换新版本 → 重启应用 → 结构自动跟上。
   - 例：`games` 表的 10 个玩法元数据列、`users.role` / `users.session_epoch`
     都会在老库上自动补齐
   - 启动日志里会看到 `[boot] 数据库结构已自动更新（建表 / 补列 / 补索引，幂等）。`
   - 失败的话日志会说清楚原因（多半是数据库账号缺 `CREATE / ALTER / INDEX` 权限），
     并给出手工执行的命令：
     `sudo -u lottery npx tsx scripts/migrate-schema.ts`
   - ⚠ 只处理**新增**（表 / 列 / 索引）。改列类型、改列名、删列这类**破坏性变更**
     不在自动迁移范围内（要手工写迁移）—— 代码里的注释会标出来
2. **播种**（`seedDatabase()`）—— 8 个彩种的玩法元数据（机构、号码区间、特别号、
   规则区间、数据源）+ 默认设置键。代码新增了配置项或彩种字段后，老库自动补齐，
   不需要重跑初始化向导；同时把 `games.source` 里历史遗留的重复拼接去重
3. **启动调度器**（每 60 秒 tick）

彩种定义本身在代码里：`src/lib/lottery/catalog.ts` 是唯一的「彩票域」静态数据
来源，展示层与预测层都从它派生。手动补种用 `npm run seed`。

### 后台左侧导航

后台采用左侧固定导航（移动端为抽屉），分为「运营」与「系统」两组：

| 页面 | 地址 | 用途 |
| --- | --- | --- |
| 总览 | `/admin/overview` | 开奖/任务/用户指标、采集成功率、快捷入口、最近任务 |
| 采集控制 | `/admin` | 彩种覆盖、批量/单彩种采集、最近任务 |
| 任务中心 | `/admin/jobs` | 按彩种/状态/日期筛选与分页、日志入口、失败任务重跑/回滚、清理历史任务 |
| 数据管理 | `/admin/data` | 数据概况、按日期/期号筛选与分页、行内编辑补录、批量删除、CSV 导出 |
| 用户管理 | `/admin/users` | 新建账号、角色切换、重置密码、强制下线、删除账号、最近登录记录 |
| 审计日志 | `/admin/audit` | 按动作/操作人筛选与分页 |
| 采集日志 | `/admin/logs` | 浏览 `data/raw/<彩种>/.log`，在线预览 ≤2 MB 或下载 |
| 备份与迁移 | `/admin/backup` | ZIP 导出/导入（只补缺失期号）、服务端备份归档下载 |
| 模型训练 | `/admin/train` | **只做训练**：各彩种训练卡片、训练记录、训练轮数与预设选择 |
| 训练设置 | `/admin/train-settings` | **设置**：默认训练轮数/批大小（落库）、训练预设管理、训练后端状态（原生 / 纯 JS 与原因） |
| 模型验证 | `/admin/validate` | **验证**：预测参数（权重/复式/模型版本）、生成号码分析、模型版本排行（哪个模型更准）、最近 30 期逐期对比 |
| 模型迁移 | `/admin/model-transfer` | 模型包上传（本机训练 → 打包 → 服务器替换）与导出备份 |
| 通知与调度 | `/admin/settings` | 调度时间、告警、企业微信、SMTP、采集范围、保留策略、定时备份 |
| 系统状态 | `/admin/system` | 数据库连通性、运行环境、调度配置、运行中任务 |

## 回滚

```bash
sudo systemctl stop lottery.service
# 切回旧 build：
cd /opt/lottery && git checkout <previous-commit>
sudo -u lottery npm ci --omit=optional && sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
sudo systemctl start lottery.service
```

业务数据在 MySQL `lottery` 库里，不在 git 内 — 回滚代码不影响数据。
SQLite 归档 `data/lottery.db` 仅在仓库 checkout 时存在（被 .gitignore 排除，
部署目标无此文件）。如果回滚到 Tasks 1-12 之前的版本，代码会读
`LOTTERY_DB` 路径下的 SQLite — 但生产 MySQL 部署下该路径不存在，
回滚前请确认目标 commit 期望的 DB 类型。

## 升级

```bash
sudo systemctl stop lottery.service
cd /opt/lottery && git pull
sudo -u lottery npm ci --omit=optional
sudo -u lottery npm run build
sudo -u lottery cp -r .next/static .next/standalone/.next/
sudo systemctl start lottery.service
```

升级后如果新增了表/列（例如用户会话版本、登录记录、审计日志），
`npm run build` 不会改数据库结构。正常重启时应用会自动执行幂等建表/迁移
（`instrumentation.ts` 启动自检）；也可以手动提前执行一次：

```bash
sudo -u lottery npm run migrate:schema
```

该命令只做 `CREATE TABLE IF NOT EXISTS` / 补列 / 补索引，幂等且不清空数据。

#### settings 修改生效时机

- **调度时间** (`schedule.fireAt`)：下一次 60s tick 即生效，无需重启
- **报警 webhook URL / enabled**：下一次 60s tick 或下一次报警触发即生效，无需重启
- **轮询间隔** (`poll.logPollMs` / `poll.heartbeatMs`)：新打开的日志页 / 下一次 `tailLog` 实例生效
- 升级 `instrumentation.ts` / `src/lib/scheduler/*` 代码后需要重启 systemd 服务

## 备份

业务数据在 MySQL。`/var/lib/lottery/` 下只有少量文件（`raw/` 里的采集源
原始 HTML、`data/lottery.db` 归档 — 本项目已切到 MySQL，应用层不再读）。

```bash
# MySQL 逻辑备份（推荐，跨版本兼容）
sudo mysqldump --single-transaction --routines --triggers \
  -u root -p lottery > lottery-backup-$(date +%F).sql

# MySQL 物理备份（更快，恢复需停服）
# 用 mysqlbackup / Percona XtraBackup 等工具

# 同时备份 raw/（采集源原始 HTML，重放需要）
sudo tar czf lottery-raw-$(date +%F).tar.gz /var/lib/lottery/raw
```

### 应用内 ZIP 备份（跨部署迁移）

**新服务器上手动导入历史开奖数据**（种子不包含开奖历史 —— `seed.ts` 只写彩种
元数据、默认设置与采集/训练计划）：

```bash
# 在有历史数据的机器上导出（默认写到 data/backups/lottery-backup-<时间戳>.zip）
npm run backup:export
npm run backup:export -- /tmp/history.zip      # 指定路径
```

实测：8 个彩种 / 38,538 期开奖 / 229,394 条奖级 / 13,871 条中奖地区 →
**3.1 MB**（内部 JSON 69 MB，deflate 压缩后很小）。

然后在服务器上：管理员登录 → `/admin/backup` → 上传该 ZIP。导入**只补齐缺失的
`(彩种, 期号)`，已有记录不覆盖** —— 重复导入安全。

导入完成后，历史数据就齐了；之后每天的采集计划（`daily` 22:00 + `verify` 23:30）
只增量补新内容，**不要在服务器上手动点「全量历史回补」** —— 那会从源头重新翻完
整个历史（几百个请求），结果与库里一样，只是慢。

管理员登录后打开 `/admin/backup`：

- **下载 ZIP 备份**：打包 `games` / `draws` / `prize_tiers` / `winner_regions`
  四张表为 `lottery-backup.json`，下载过程不改库。
- **导入 ZIP**：上传其他部署导出的 ZIP（也接受裸 JSON），只补齐本地缺失的
  `(彩种, 期号)`，已有记录不覆盖；包内同期号重复时取最后一条。导入完成后
  会自动回填各彩种的最早开奖日期。
- **定时备份归档**：在「通知与调度」中开启每日定时备份（默认 03:30，保留 7 份），
  归档写入 `data/backups`；本页可列出并下载这些归档，也可立即生成一份。

迁移新服务器时推荐流程：旧站导出 ZIP → 新站建库并初始化管理员 →
新站 `/admin/backup` 导入 ZIP（或直接下载旧站定时备份归档）→ 再启用每日采集。

### 保留策略与清理

`/admin/settings` 的「数据保留与清理」分别配置登录记录、采集日志与历史任务行的
保留天数（0 表示永不清理）；开奖数据不受影响。保存后点「立即按策略清理」执行一次，
清理结果会显示删除数量并写入审计日志。

### 采集范围

每日采集（调度、后台「批量采集」与失败重跑）默认抓每个彩种最近 3 期，用于补齐新开奖。
可在 `/admin/settings` 的「采集范围」中改为 1–100 期，保存后任务执行器立即生效。

历史回补有两种方式：

- **后台按钮**（推荐）：`/admin` 采集控制页的「拉取全部历史」对全部彩种跑全量；
  表格中每个彩种那一行的「全量」只跑单个彩种。两者都会传给 `collect.ts --full`，
  忽略「采集范围」上限，逐页抓取全部历史。全量任务耗时长（单彩种也可能数十分钟），
  期间同一彩种不能触发其他采集，建议先单彩种试跑。
- **ZIP 导入**：已有其他部署的备份时，直接 `/admin/backup` 导入，只补缺失期号，最快。

全量任务在任务中心会记录 `options.full = true`，便于区分日常采集与历史回补。

### 抓取代理（服务器出不去网时）

有些服务器的出口网络访问不到开奖数据源（`www.cwl.gov.cn` / `jc.zhcw.com` /
`webapi.sporttery.cn` —— 超时、被拒、或被运营商劫持），这时采集要走代理。

**怎么配**（两种方式，后台的优先）：

| 位置 | 写法 | 特点 |
|---|---|---|
| 后台 `/admin/settings` → 「抓取代理」 | 填**主机 / 用户名 / 密码**（三个框分开填） | 运行期可改，**改完立刻生效**（下次采集就用），还能**勾选哪些请求走代理**、有「测试代理」按钮 |
| 配置文件 `.env` | `LOTTERY_FETCH_PROXY=http://1.2.3.4:8080` | 服务器级默认，重启才生效 |

优先级：**后台设置 > 环境变量 > 直连**。

**哪些请求走代理（后台可勾选）**：

| 勾选项 | 覆盖的出站请求 |
|---|---|
| **开奖数据采集**（默认勾上） | `www.cwl.gov.cn` / `jc.zhcw.com` / `webapi.sporttery.cn` |
| **企业微信通知** | 群机器人 webhook（`qyapi.weixin.qq.com`） |
| **通用告警 webhook** | 「通知与调度」里配的通用 webhook 地址 |

> 为什么要分范围：代理往往**只对某些目标有用**。比如服务器在香港，
> 开奖数据源要经大陆代理，而企业微信通知直连就很快 —— 绕一圈反而慢，
> 还可能触发对方的风控。一个总开关会把所有出站流量都拖进代理。
>
> 邮件（SMTP）不在列表里：它不是 HTTP，代理机制完全不同。
> 只设环境变量 `LOTTERY_FETCH_PROXY`（不配后台）时，只有**采集**走代理。

**只支持 HTTP 代理**（`http://` / `https://`）—— Node 的 fetch（undici）只实现了
HTTP 代理的 CONNECT 隧道，没有 SOCKS。Clash / V2Ray / sing-box 的 **mixed（混合）
端口**同时收 HTTP 和 SOCKS5，用它的 HTTP 端口即可：

```
Clash 默认 mixed 7890 · V2Ray 默认 http 10809 · sing-box 默认 2080
```

**远程代理也支持**（有公网 IP 的）—— 后台把 **主机 / 用户名 / 密码**分开填，
存起来仍然是一个完整 URL：

```
主机     1.2.3.4        （或 proxy.example.com:8080，或带 http:// 的完整地址）
用户名   your-account
密码     your-password
```

密码框**不回显**（留空 = 不修改已保存的密码；用户名清空 = 去掉认证）。
密码会转成 `proxy-authorization` 头发给代理；日志与页面上只显示
`http://user:***@1.2.3.4:8080`（不泄露）。

**怎么确认配好了**：后台点「测试代理」——它会真发一次请求到福彩接口，
返回「代理可用 ✓ 123 毫秒 · 接口返回 1 条记录」就说明通了；
连不上会显示具体错误（端口没监听 / 认证失败 / 代理自己也出不去）。

> 代理只影响上面勾选的那几类出站请求。站点的其它请求（页面、模型导入、
> 备份导出）本来就不出网，不受影响。

```bash
# 命令行同样默认最近 3 期（服务器上的配置文件在 /var/lib/lottery/）
npx tsx --env-file=/var/lib/lottery/lottery.env src/scripts/collect.ts

# 需要全量历史时显式指定
npx tsx --env-file=/var/lib/lottery/lottery.env src/scripts/collect.ts --full

# 从 raw/ 存档完整重建（不受期数限制）
npx tsx --env-file=/var/lib/lottery/lottery.env src/scripts/collect.ts --replay
```

`/var/lib/lottery/data/lottery.db` 保留为归档（应用不再读，但留个底）。
如要清理，删除前确认 MySQL 已迁入完成 + 验证过行数。

## 故障排查

| 症状 | 检查 |
|---|---|
| 启动失败 exit 1 | `journalctl -u lottery.service -n 50` |
| **`EADDRINUSE`（端口被占）** | 服务其实已经起来了，**不要再手动跑 `npm run start`** —— systemd 管的实例正占着 6660。改用 `sudo systemctl status lottery` 确认。端口是 6660（不是 3000）；`ss -ltnp \| grep 6660` 看是谁占着 |
| 启动报 `Command /usr/bin/node is not executable` | node 用 nvm 装的 → 用 `sudo scripts/install-systemd.sh` 装单元（它会按 `command -v node` 改写 ExecStart） |
| 502 Bad Gateway | `systemctl status lottery`；6660 端口是否监听（`ss -ltnp \| grep 6660`）；nginx upstream 端口要与应用的 6660 一致 |
| SESSION_SECRET 报错 | 配置文件里 `SESSION_SECRET` ≥32 字节 |
| `/admin/login` 返回 500 + 日志里 `SESSION_SECRET must be ≥ 32 bytes` | 配置文件里没有 `SESSION_SECRET`。**走一遍 `/setup` 第 ① 页即可**（它会自动生成并写进配置 + 当前进程立即生效）；或手动加一行 `SESSION_SECRET=<openssl rand -base64 48>` 后重启 |
| /admin 无限重定向 | 浏览器清 cookie；MySQL `users` 表是否被清 |
| 页面无样式 / 按钮点击无反应 | 漏了 `cp -r .next/static .next/standalone/.next/`；看浏览器 console 是否 `/_next/static/...` 404 |
| **整站白屏、报 `ChunkLoadError: Failed to load chunk …` / chunk 返回 500（`text/plain`）** | 同上：static 没拷进 standalone（Next 的 standalone 产物默认不含 `.next/static`）。跑 `sudo -u lottery bash scripts/verify-standalone.sh` 自检，再 `cp -r .next/static .next/standalone/.next/` 并重启 |
| MySQL 连接错误（`ETIMEDOUT` / `ECONNREFUSED`） | `MYSQL_HOST` / `MYSQL_PORT`；`systemctl status mysql` 或 `mysqladmin ping` |
| `ER_ACCESS_DENIED_ERROR` | 配置文件里 `MYSQL_USER` / `MYSQL_PASSWORD` 与 MySQL 用户匹配 |
| `ER_BAD_DB_ERROR`（database doesn't exist） | `MYSQL_DATABASE` 库未建；`mysql -e "CREATE DATABASE lottery DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci;"` |
| 启动报 `Failed to load environment files` | `/var/lib/lottery/lottery.env` 不存在 → `cp .env.example /var/lib/lottery/lottery.env && chmod 600 … && chown lottery:lottery …` |
| 数据库地址变成 `1.2.3.4 # 生产库` | 配置里写了行尾注释 —— systemd 的 `EnvironmentFile` 不剥注释，注释另起一行 |
| 向导提示「写入失败」 | `/var/lib/lottery/lottery.env` 不可写（属主不是 lottery / 权限不是 600） |
| `ER_TRUNCATED_WRONG_VALUE` for DATETIME | 见下方「MySQL 部署 → 已知问题」 |
| **训练任务几秒就失败、错误是「watchdog: 进程已退出」、日志为空** | 多半是训练脚本**拒绝训练**（没有可用的 tfjs-node 原生后端，且配置里没开纯 JS 训练）。在配置文件里加 `LOTTERY_ALLOW_SLOW_TRAINING=1` 后重启服务；或装上原生后端（`sudo -u lottery bash scripts/install-tfjs-node.sh`）。新版会在任务行里直接写出这条原因 |
| **训练任务几秒就失败、错误是「没有可用的 tfjs-node 原生后端」，但 tfjs-node 明明装了** | 「装了」≠「能用」：原生 binding 加载失败（下载不到 / Node ABI / glibc / 内存），`loadTf()` 静默退回纯 JS。用上面的「原生后端装了却用不了」一节探一次，拿到确切原因 |
| **`npm ci` 之后 tfjs-node 不见了（训练又变慢或被拒绝）** | `npm ci` 会清空整个 `node_modules`。顺序必须是 `npm ci` 先、`sudo -u lottery bash scripts/install-tfjs-node.sh` 后；已经装好时不要重复跑 `npm ci` |
| `npm test` 4 个 e2e 失败 | `test/auth/e2e.test.ts` 的 4 个 — pre-existing，与本次迁移无关 |
| `npm run typecheck` 33 errors | `app/admin/*` / `app/game/*` / `src/lib/jobs/log-stream.ts` 内的 pre-existing 类型错误，与本次迁移无关 |

## MySQL 部署

### 准备数据库

```sql
CREATE DATABASE lottery
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;
```

业务账号（不要用 root 跑生产）：

```sql
CREATE USER 'lottery'@'10.0.%' IDENTIFIED BY '<strong-password>';
GRANT ALL PRIVILEGES ON lottery.* TO 'lottery'@'10.0.%';
FLUSH PRIVILEGES;
```

把 `%` 换成实际允许连的网段（localhost / 内网 IP 段）。`ALL PRIVILEGES`
仅限 `lottery.*` 库，不给全局权限；DDL（CREATE/ALTER/DROP）+ DML 全
包，因为迁移脚本会建表（`ensureSchema()`）且 `applyMigrations()` 会
`ALTER TABLE draws ADD COLUMN batch_id` 应对历史实例。

### 运行迁移

```bash
cd /opt/lottery
sudo -u lottery npm run migrate:mysql -- --dry-run
```

dry-run 输出 7 张表的预期行数：

```
[dry-run] games            expected rows: 8
[dry-run] draws            expected rows: 37,862
[dry-run] prize_tiers      expected rows: 222,888
[dry-run] winner_regions   expected rows: 16,225
[dry-run] jobs             expected rows: 8
[dry-run] users            expected rows: 0
[dry-run] settings         expected rows: 4
```

并对比 MySQL 当前行数 — `delta` 表示 dry-run 后会插入多少。第一次部署
delta 应当等于 expected rows（库是空的）；重跑则取决于是否已迁移过
（脚本会 TRUNCATE 然后 INSERT，所以 delta 始终等于 expected）。

确认无误后真实运行：

```bash
sudo -u lottery npm run migrate:mysql
```

脚本在单事务内：失败自动 rollback。`prize_tiers` 22 万行可能慢，
分批插入（`BATCH_SIZE=5000`），有进度日志。失败时检查
`journalctl` / 控制台报错，常见原因见下方「故障排查」。

迁移完成后用 MySQL 客户端核对行数（应等于上面 dry-run 期望值）：

```sql
SELECT 'games' tbl, COUNT(*) cnt FROM games
UNION ALL SELECT 'draws', COUNT(*) FROM draws
UNION ALL SELECT 'prize_tiers', COUNT(*) FROM prize_tiers
UNION ALL SELECT 'winner_regions', COUNT(*) FROM winner_regions
UNION ALL SELECT 'jobs', COUNT(*) FROM jobs
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'settings', COUNT(*) FROM settings;
```

### 启动 Next.js

回到上方「安装 → 5. 构建 → 6. systemd → 7. 启动」流程。配置文件
（`/var/lib/lottery/lottery.env`）里 6 个 `MYSQL_*` 变量必须齐全；缺了不会让
服务起不来（懒加载），但第一次查库时会报明确的错（如
`Error: MYSQL_HOST is required`）。`SESSION_SECRET` 同理：必须在 32 字节以上，
否则登录会话不可用。

启动后行为：

- 浏览器 `http://localhost:6660/` → 公开页面（前端 React Server Component 查
  MySQL `draws` / `games`，无样式问题查上方「故障排查」）
- 浏览器 `http://localhost:6660/admin` → 同之前，缺 `SESSION_SECRET` 报
  错（与本次迁移无关，沿用现有行为）

### 已知问题

- **DATETIME 转换**：`src/lib/db/util.ts#toMySQLDatetime()` 处理 ISO 8601 → MySQL
  `DATETIME` 字符串。Task 11.5 已修；不再出现 `ER_TRUNCATED_WRONG_VALUE`。
  若再出现，检查是否有新写入路径忘了走 helper。

- **`ADD COLUMN IF NOT EXISTS`**：`schema-mysql.ts#applyMigrations()` 用
  `INFORMATION_SCHEMA.COLUMNS` 查存在性再 `ALTER`，**不依赖** MySQL 8.0+
  的 `IF NOT EXISTS` 语法。所以 MySQL 5.7 也能跑（项目本地用 5.7.44 验证过）。
  简报里说「MySQL ≥ 8.0.29」是早期口径，实际放宽到 5.7+。

- **pre-existing 测试/类型错误**：`npm test` 4 个 `test/auth/e2e.test.ts`
  失败（pre-existing，与 MySQL 迁移无关，Task 11 前后行为一致），
  `npm run typecheck` 33 errors（pre-existing UI/admin 组件类型问题，
  单独 tracking）。本次任务不动这两类问题。

- **数据回填**：迁移后 `jobs` 表只有 8 行（应用层调度产生的），`users`
  表 0 行（需通过 `/admin/login` 首次注册）。这两张表是 dry-run 之后的
  写入，迁移脚本不会写。

## Predict Engine Models

The prediction engine uses one trained LSTM model per lottery game. Models are
trained offline and committed as JSON artifacts.

### First-time deployment

```bash
# 1. Install dependencies（tfjs-node 是 optionalDependencies：
#    平台没有可用预编译包时安装不会失败，训练自动退回纯 JS 后端）
npm install

# 2. Train models — either from the admin UI or the CLI
#    Admin UI: /admin/train → pick a game → 开始训练
#    CLI (sequential for --all; native backend ~5-10 min per game):
npm run train:lstm -- ssq
npm run train:lstm -- --all

# 3. Verify artifacts
ls data/models/
# Expected: ssq-model.json, ssq-weights.bin, ..., qlc-weights.bin

# 4. No restart required
#    The next prediction request loads the new model files lazily.
```

The training script loads `.env.local` automatically, so the CLI no longer
needs manually exported MYSQL_* variables. Web-triggered training inherits
the Next.js process environment.

### TensorFlow backend

训练与推理优先使用 `@tensorflow/tfjs-node`（原生 C++ 后端）。它是
optionalDependency：没有对应平台预编译 binding 时（例如 Windows + Node 25）
`npm ci` 仍会成功，运行时自动退回纯 JS 的 `@tensorflow/tfjs`。
纯 JS 后端功能一致，但训练慢一个数量级以上——100 epochs 约需数小时，
适合低频离线训练，不适合频繁重训。训练日志首行会打印实际使用的后端。

> **训练只在服务器上跑。** 训练脚本在没有原生后端时**默认拒绝执行**
> （退出码 2），避免在开发机上误跑几小时的纯 JS 训练。
> 确实需要本机冒烟验证时，显式加 `--allow-slow-backend`：
>
> ```bash
> npm run train:lstm -- ssq --allow-slow-backend
> ```
>
> 正常路径：服务器上 `/admin/train` →「开始训练」，或在服务器上执行
> `npm run train:lstm -- <彩种>`。
>
> 手工跑命令行训练时，数据库连接来自 `LOTTERY_ENV_FILE` 指向的配置文件
> （systemd 的 `EnvironmentFile` 指向同一个文件），训练脚本会自动读它 ——
> 应用目录里没有 `.env`，所以这一步不能省。若用的是别的路径，显式指定：
>
> ```bash
> LOTTERY_ENV_FILE=/var/lib/lottery/lottery.env npm run train:lstm -- ssq
> ```
>
> 手工训练**不走** systemd 的 `nice +10` 与 `CPUQuota`（那两条只约束 systemd
> 起的进程），4 核机器上它会跟 Web 服务抢核。手工跑时用 `CpuGuard` 的占空比
> 兜底（默认 90%），建议压低一点、放在低峰期：
>
> ```bash
> LOTTERY_CPU_MAX_RATIO=0.6 npm run train:lstm -- ssq
> ```


### Without trained models

If models are missing, the DlProvider falls back to a **deterministic uniform
distribution** and displays "LSTM 模型未加载，使用启发式替补" in the UI. The
engine still works with Bayes + Markov only. Uniform output carries no
information, so the adaptive weight mode will usually down-weight it; in
manual mode set the DL weight to 0.

### Retraining

Use `/admin/train` (background process, log page, per-game single-flight lock)
or re-run `npm run train:lstm -- <gameCode>`. The script builds deterministic
artifacts from MySQL data and rewrites `weightsManifest` so the saved weights
match the inference-side filename.

### CPU 配额（避免系统过载）

训练是**唯一**能吃满 CPU 的进程。它和 Web 服务跑在同一台机器上，训练一跑起来
页面响应、采集、备份都要排队。三层防护：

| 层 | 机制 | 位置 |
| --- | --- | --- |
| 应用层 | 每轮训练后检查「累计 CPU / 累计墙钟」（单位：核），超过「比例 × 核数」就**同步补睡**（真睡，不占 CPU） | `src/lib/train/cpu-guard.ts` |
| 调度优先级 | 训练进程 `nice +10`，有别的进程要跑时让它们先跑（POSIX） | `scripts/train-lstm.ts` |
| 硬上限 | systemd `CPUQuota` —— 安装脚本按 `nproc` 自动写成「核数 × 90%」 | `deploy/lottery.service` |

上限的含义是「**允许占用整机 CPU 的比例**」，默认 90%（给系统留 10%）：

| 机器 | 允许占用 | 效果 |
| --- | --- | --- |
| 1 核 | 0.9 核 | 单线程训练每跑 9 分钟让出 1 分钟 |
| 4 核 | 3.6 核 | 原生后端线程池最多用 3.6 核 |
| 16 核 | 14.4 核 | 原生后端可跑满线程池，机器仍留 10% |

单线程的纯 JS 后端在多核机器上只占 1 核，永远不会触发补睡 —— 这是对的，
它本来就只占一个核；机器级的硬上限另有 systemd 的 `CPUQuota` 兜底。

可在后台「通知与调度 → CPU 配额」里改（写进 `settings.cpu`）。取值优先级：
**环境变量 `LOTTERY_CPU_MAX_RATIO` > 后台设置 > 默认 0.9**。

```bash
LOTTERY_CPU_MAX_RATIO=0.5   # 只用一半，留一半给系统（0..1，默认 0.9；设 1 = 不限）
```

实测（Linux 真机，WSL Ubuntu 24.04 / 16 核）：满负荷 busy-loop 压测下，占用率
稳定在 **0.900**；补睡发生在每轮训练之间。

> ⚠ **tfjs-node 的原生后端有个上游 bug，必须打补丁**：
> `@tensorflow/tfjs-node` 4.20–4.23 的发布产物把 tfjs-core 的 util 误当成 Node
> 内置的 util（`require("util")`），于是 `util.isNullOrUndefined` 不存在 ——
> 凡走 `createTensorsTypeOpAttr` 的算子（Reshape / eye）一调用就 TypeError。
> 表现是「加载成功、看起来正常，一到训练就炸」（`tf.zeros` 能用，`tf.eye` 崩）。
>
> 应用在加载前会给 Node 内置 util 补上这个函数（`src/lib/predict/tf.ts` 的
> `patchNodeUtil`），并在加载后**真跑一个算子**做探针（`probeNativeBackend`）——
> 探针不通过就自动退回纯 JS 后端（功能一致，只是慢）。所以即使上游修好了、
> 或者换了别的平台，也不会出现「训练跑到一半崩」。
>
> 纯 JS 后端在 Linux 上不需要 tfjs-node 也能跑（`npm ci --omit=optional`
> 可省掉 384 MB），代价是训练慢一个数量级。

### 采集计划与训练计划

两个计划表，各自带自己的时间表：

- `collect_plans` —— 抓取计划（触发时刻、模式、覆盖彩种）。默认播种**两条**：
  - `daily` —— 当天开奖后的首次抓取，fire_at 沿用原 `settings.schedule.fireAt`
    （**22:00**）。各彩种 21:15–21:30 开奖，抓「当天」必须等开奖之后。
  - `verify` —— **复采校验**，固定 23:30。它兜两次底：
    ①第一次抓取时数据源还没入库，第二次再抓一次（recent 模式本来就是「抓最近
    N 期」，重复抓幂等，顺便补上昨天漏掉的期号）；②此时所有彩种都已过宽限期
    30 分钟（快乐8 21:30 → 23:30 是 120 分钟），还缺数据就一定是数据源真的坏了
    → `failed` → 告警。否则只有第一次抓取会判失败，而它恰好落在宽限期边界上，
    容易误报。

  **有启用的计划时按计划触发**，全部停用才回退到旧的全局开关。

> **老环境升级**：播种的规矩是「已存在的行不覆盖 —— 用户改过的时间不能被冲掉」，
> 但这会让**仍然是旧默认值**的行永远停在旧值上（例如采集时间 02:30 → 22:00
> 对老库不生效）。所以 `migrateLegacyDefaults()` 只迁移「值仍等于旧默认值」的
> 行：采集时间 02:30 → 22:00、`settings.schedule` 同步、训练计划补上周计划
> （只动轮数/批大小都还是预设值的行）。用户改过的值一律不动。
>
> 服务器首次启动就会自动跑一遍迁移（`seedDatabase` 的一部分），不需要手动操作。
- `train_plans` —— 训练预设（轮数、批大小、范围）+ **周计划**
  （`fire_at` + `fire_days`，0=周日）。默认播种三档：

  | 预设 | 轮数 | 批大小 | 自动执行 |
  | --- | --- | --- | --- |
  | 快速验证 | 10 | 64 | 不自动（手动） |
  | 日常训练 | 30 | 32 | 每周一 03:00 |
  | 完整重训 | 100 | 32 | 每周六 03:00 |

训练按周排而不是按天：纯 JS 后端下 30 轮约 45 分钟/彩种，每天跑既没意义也
抢 CPU。

> ⚠ **训练是串行的：同一时刻只跑一个彩种。**
>
> 8 个 LSTM 同时 fit 会把 4 核 CPU 与内存打满（每个 LSTM 都要吃一份特征
> 张量），训练页本来也不支持并发。所以：
>
> - **计划训练**（周计划触发）每次只启动**一个**彩种，训完由下一次调度
>   tick（每分钟）接着训下一个，直到计划覆盖的彩种全部训完，才标记
>   「今天跑过」；
> - **手动训练**（后台按钮）在有训练在跑时会被拒绝，提示
>   「已有训练任务在运行」；
> - **命令行** `npm run train:lstm -- --all` 本来就是串行的。
>
> 闸门在 `spawnTrain`（唯一的训练启动入口），所以三条路径都受同一把锁约束。
> 唯一能绕开它的是**手工再跑一个 `npm run train:lstm`** —— 那是另一个进程，
> 不走闸门，别在服务器上并发跑。
>
> 因此「完整重训」这个 100 轮的周计划，**8 个彩种要跑一整夜**
> （按每彩种 30–60 分钟估）。首次部署建议先把它停用：
>
> ```sql
> UPDATE train_plans SET enabled = 0 WHERE code = 'full';
> ```
>
> 用后台页面「训练计划」停用也行。

> 💡 **训练卡死了怎么办**：判据是「**训练日志 30 分钟没有更新**」（每轮写一次，
> 原生约 19 秒/轮、纯 JS 约 57 秒/轮），不是「跑了多久」——
> 一次合法的训练可以很长（500 轮 ≈ 7.9 小时），用总时长去判会误杀正常训练。
> 判定为卡死后：看门狗**真的把那个进程杀掉**（否则它继续吃 CPU，而串行闸门
> 已经放行第二个训练 → 两个 LSTM 抢 CPU/内存），并把任务标成 failed。
> 杀之前会核对 `/proc/<pid>/cmdline` 里有没有这个任务号 ——
> pid 可能被系统回收复用，误杀无辜进程在生产上是不能接受的事。

采集任务的空响应分三态（`fetched` / `no_data` / `failed`），判定依据是彩种的
开奖时间表：

- 今天不是该彩种开奖日 → `no_data`
- 还没到开奖时间 / 刚过开奖时间（**30 分钟宽限，含边界**）→ `no_data`
- 过了宽限期仍无数据 → `failed` → `job_failed` 告警

宽限期取闭区间是刻意的：定时采集安排在开奖后 30 分钟（快乐8 21:30 开奖 →
22:00 采集），开区间会把「开奖那一刻数据源还没入库」判成失败，每天误报一次。

`no_data` 不算失败：脚本退出码 0，任务状态 `done`，不触发告警；只有 `failed`
才退出码 1 并告警。

> 注意：`no_data` 只在**源真的返回空**时出现。recent 模式打的是历史查询接口，
> 返回的是最近 N 期 —— 所以「今天不开奖的彩种」照样会返回上一期的数据（幂等
> upsert，`newCount=0`），不会误判成无数据。这一轮同时也是**补漏**机制：昨天
> 采集失败，今天会把它捞回来。所以不要按「今天是否开奖」跳过彩种。


排障时可以用 `LOTTERY_NOW` 固定判定时钟（本地时区的 ISO 时间），生产环境不要设置：

```bash
LOTTERY_NOW=2026-06-01T23:30:00 npm run collect -- pl3 --replay   # 强制走「失败」分支
LOTTERY_NOW=2026-06-01T20:00:00 npm run collect -- pl3 --replay   # 强制走「无数据」分支
```

它只影响三态判定，不影响任务记录里的时间戳。

计划刷新会写审计日志（`action='collect_plan_run'` / `'train_plan_run'`），
在 `/admin/audit` 里能筛出来。

### Export / import models

Train locally, deploy only the artifacts:

```bash
# On the machine with the historical data:
npm run train:lstm -- ssq
npm run model:bundle -- ssq
# -> data/models/lottery-model-ssq-<timestamp>.zip

# On the server: /admin/train → 模型迁移 → 导入本地训练的模型
# (admin only, ZIP ≤ 32MB, rejected while the same game is training)
```

Import validates the ZIP layout, the game code, and the weight byte count
against `weightsManifest` before replacing `data/models/<code>-model.json`
and `<code>-weights.bin`. No restart is needed. The same panel exposes a
「下载模型」 button per trained game for backups or moving models between
servers.

### Storage

实测（真实构建模型并落盘测量）：

| 彩种 | 参数量 | model.json | weights.bin | 合计 |
| --- | --- | --- | --- | --- |
| 双色球 / 大乐透 / 七乐彩 | 2.7–2.8 万 | 1.9 KB | 104–110 KB | ~110 KB |
| 福彩3D / 排列3 / 排列5 / 七星彩 | 2.0 万 | 1.9 KB | 79 KB | 81 KB |
| 快乐8 | 4.3 万 | 1.9 KB | 167 KB | 168 KB |

- 8 个彩种合计 **约 818 KB**
- model.json（拓扑 + manifest）**已提交**；weights.bin（参数）**不进版本库**
- 模型很小（2–4 万参数），这也是 GPU 对它没有收益的原因

### 模型版本与评测

每次训练除了更新当前生效的模型，还会把产物再存一份到
`data/models/history/<彩种>/<版本>-model.json|weights.bin`，并在
`model_train_jobs` 记录 `final_loss` / `artifact_version` / `data_snapshot`
（训练时数据里的最后一期）。

保留策略是「**最近的 3 个 + 评分最好的若干个**」，共 10 个：
刚训出来的版本还没被评测过（没有评分），按评分删会把它立刻删掉，所以最近的
几个无条件保留，剩下的名额按评分择优。评分不出来的版本排在后面。

评测记录按**最近 30 期**裁剪（`PREDICTION_KEEP_ISSUES`）；10 期时每个版本只有
10 个样本，Brier 差 0.01 以内基本是噪声。补分有两个触发点：生成号码分析时补
上一批，以及采集到新一期后立刻补（`src/scripts/collect.ts` 收尾），不依赖
「开奖后还有人再点一次预测」。

当前模型的记录按模型文件里的 `trainingMeta.version` 归属，不再统一写
`'current'` —— 否则重训后新旧 current 的命中/Brier 会被聚合到同一行。
「当前」徽章按**现在**生效的版本重算，而不是信记录时的 `is_current`。

评分用两个指标，主排序是 **Brier 校准分**：

| 指标 | 含义 | 方向 | 样本敏感度 |
| --- | --- | --- | --- |
| Brier 校准分 | Σ(p_i − y_i)² / N，预测概率与实际号码的均方误差 | 越小越准 | 低（连续量，几十期就能看出差异） |
| 平均命中个数 | Top1 组合命中了几个主号 | 越大越好 | 高（0/1 离散统计，样本少时基本是噪声） |

为什么主排序是 Brier：6 个号码里随机命中的期望约 1.1 个，两个几乎等价的模型
要跑几百期开奖才分得出高下 —— 实测差 1 个 epoch 的两个模型逐号最大差异只有
4.1e-3、余弦相似度 0.9998，命中排行在样本攒够之前基本是噪声排序。Brier 衡量
的是「预测概率 vs 实际频率」的偏差，不依赖单期运气。

训练**固定了随机源**（`src/lib/train/reproducible.ts`）：种子由「彩种 + 轮数 +
批大小 + 数据快照」派生，因此

- 同参数 + 同数据 ⇒ 权重**逐字节相同**（实测两次训练 SHA256 一致）
- 数据变了（采集了新期号）⇒ 模型不同，且能确定是数据导致的

每次「生成号码分析」时，历史版本也会各跑一遍并记录（`model_predictions`）：
存下**该版本自己的逐号概率分布**（`probabilities`），开奖后按真实号码回填命中
与 Brier 分数（`brier`）。`/admin/train` 的「模型版本排行」按 Brier 排序，
没有概率分布的老记录（`brier` 为 NULL）排在后面、内部按命中数排。也可以离线
对比：

```bash
npx tsx scripts/compare-models.ts qxc                       # 当前模型 vs 最近历史版本
npx tsx scripts/compare-models.ts qxc <版本A> <版本B>       # 两个历史版本
```

注意：Brier 与命中个数都只说明「这批样本上的表现」，**不代表中奖概率**——
每期开奖独立随机，模型再准也不能提高中奖率。

排行榜（`/admin/train`）可按**彩种**切换，也可用三个排序键切换：
校准分 Brier（默认）、主号平均命中、样本数。没有概率分布的老记录
（`brier` 为 NULL）在 Brier 排序里排最后。

`model_predictions` 的 `probabilities` / `brier` 两列由 `applyMigrations()`
幂等补齐，老库直接部署即可（老记录没有概率分布，排行榜里排在有校准分的版本
后面）。

Logs for web-triggered training live under `data/raw/train/.log/<uuid>.log`
(gitignored with the rest of `data/raw/`).

后台训练任务的日志由**训练脚本自己写入**（`--log-file=<path>`，脚本内部 tee
stdout/stderr），不是靠父进程把 stdout 重定向到文件句柄。Windows 上经 shell
启动的子进程不会继承那个句柄（实测会得到 0 字节日志），改成脚本自己写之后
两个平台行为一致，且日志只有一个写入方、不会出现重复行。


### Production deployment

- `@tensorflow/tfjs-node` is **not a dependency any more** — the default
  deployment uses the pure-JS backend. Measured on the same box: inference is
  **5.6× faster** in pure JS (9.9 ms vs 55.3 ms — the native path pays a
  JS↔C++ boundary cost per op, which dominates on a `[1, 20, 34]` input),
  training is 3.1× slower (12.7 h vs 4.1 h for 100 epochs × 8 games), the
  dependency tree drops 390 MB and 5 install-time advisories, and nothing has
  to be downloaded from `storage.googleapis.com`. Rationale: inference is the
  high-frequency path, training is a weekly background job.
- To go back to the native backend (when the box can reach Google's CDN and
  training throughput matters more): `npm i @tensorflow/tfjs-node@^4.22.0 --no-save`
  and drop `LOTTERY_ALLOW_SLOW_TRAINING=1` from the config.
- With the pure-JS backend you must set `LOTTERY_ALLOW_SLOW_TRAINING=1` in the
  config file, otherwise the training script refuses to run (exit code 2).
- The admin training button spawns `npx tsx scripts/train-lstm.ts` from the
  Next.js process, so `tsx` must remain installed in the runtime environment —
  it is a **runtime** dependency (moved out of `devDependencies` on purpose).
  Keep the full `npm ci` output.
- If the native binding is missing, inference still works: `DlProvider` loads
  models through the pure-JS backend instead of falling back to Bayes + Markov only.

