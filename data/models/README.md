# Predict Engine Models

Trained LSTM artifacts per game.

## Files

- `<gameCode>-model.json` — model topology + `weightsManifest`（训练产物，不进仓库）
- `<gameCode>-weights.bin` — model weights（同上）

`model.json` 的 `weightsManifest.paths` 指向同目录下的 `<gameCode>-weights.bin`，
两个文件必须成对出现，推理端（`DlProvider`）才能加载。
两者都是**训练产物**：训练在服务器上跑，产物留在那台机器上，不进 git
（`data/models/.gitignore` 已忽略）。

## Generate

**训练在服务器上跑**（有 `@tensorflow/tfjs-node` 原生后端，快一个数量级以上）。
本机（Windows 装不上原生 binding，训练退回纯 JS、慢得离谱）默认拒绝训练，
脚本会直接退出并提示改到服务器跑；确实要冒烟验证时显式加 `--allow-slow-backend`。

后台（推荐，在服务器上执行）：

1. 管理员登录 `/admin/login`
2. 打开 `/admin/train`
3. 选择彩种 → 点击「开始训练」
4. 在「训练记录」里查看日志/取消任务

命令行（在服务器上执行）：

```bash
npm run train:lstm -- ssq    # one game
npm run train:lstm -- --all  # all games, sequential
```

其他参数：

```bash
npm run train:lstm -- ssq --epochs=50 --batch-size=32
```

命令行训练会自动加载 `.env.local`；后台训练继承 Next.js 进程的环境变量。

训练完成后**不需要重启服务**：下一次预测请求会重新加载模型文件。
训练期间预测继续使用旧模型。

## 导出与导入

模型迁移（服务器 → 服务器，或把已训好的产物搬到另一台机器）：

```bash
# 目标机器不需要数据库历史数据，只需模型产物
npm run model:bundle -- ssq
# 默认输出 data/models/lottery-model-ssq-<时间>.zip
```

然后管理员打开 `/admin/train`，把 ZIP 上传到「模型迁移 → 导入模型」。
导入会校验 `model.json` 的 `weightsManifest` 与权重文件字节数，校验通过后替换
`data/models/<彩种>-model.json` 与 `<彩种>-weights.bin`，下一次预测自动生效。

反向导出：`/admin/train` 每个彩种卡片的「下载模型」按钮，或
`npm run model:bundle -- <彩种>`。

限制：ZIP ≤ 32MB；同一彩种正在训练时拒绝导入（避免覆盖正在写入的产物）。

## Backend

优先使用 `@tensorflow/tfjs-node` 原生后端。它是 optionalDependency：
平台没有可用预编译包时（例如 Windows + Node 25），训练与推理都会自动退回
纯 JS 的 `@tensorflow/tfjs`（功能一致，但明显变慢）。训练日志首行会打印
实际后端名称；**训练脚本在没有原生后端时默认拒绝执行**（见上）。
