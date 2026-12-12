import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // better-sqlite3 只被一次性迁移脚本 scripts/migrate-sqlite-to-mysql.ts 用到
  // （已降为 optionalDependencies），应用运行时不再需要它。
  serverExternalPackages: ['@tensorflow/tfjs-node'],
  output: 'standalone',
  // 跳过构建期的**类型检查**。
  //
  // 为什么：服务器用 `npm ci --omit=optional` 部署（不装 tfjs-node 原生后端，
  // 换 0 漏洞 + 少 390 MB），而 **TypeScript 7 是原生（Go）实现，它的平台
  // 二进制（@typescript/typescript-linux-x64 等）也是 optionalDependencies**
  // —— `--omit=optional` 会把它们一起跳过，于是构建期跑 tsc 时报
  // 「Unable to resolve @typescript/typescript-linux-x64」，**整个 build 失败**。
  //
  // 类型检查本来就该在**本地**做：交付包的质量门禁（scripts/copy-to-up.py）
  // 已经跑过 `npx tsc --noEmit`（TS 7 原生实现，2.4 秒）+ 全量单测 + build，
  // 服务器只负责运行、不做验证 —— 这也是本项目一贯的原则。
  //
  // 注意：这只跳过**类型错误**。真正的编译错误（语法、模块解析失败）
  // 仍然会让 build 失败。
  typescript: {
    ignoreBuildErrors: true,
  },
  // 运行时数据不进构建产物：
  //   data/  采集存档、模型文件、备份归档 —— 都是运行时状态，由「模型迁移 ZIP」
  //          导入或程序自己写；服务器上按需创建即可。
  //   test/  测试夹具（真实 API 响应样本），生产不需要。
  //   Up/    本地交付包目录，不该被复制进自己的构建产物。
  // 不排除的话，本地一次构建就能把 70 MB+ 的 data/raw 打进 standalone，
  // 服务器上每次重新构建都会再胀一圈。
  outputFileTracingExcludes: {
    '*': ['data/**/*', 'test/**/*', 'Up/**/*'],
  },
};

export default nextConfig;
