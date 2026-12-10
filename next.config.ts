import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // better-sqlite3 只被一次性迁移脚本 scripts/migrate-sqlite-to-mysql.ts 用到
  // （已降为 optionalDependencies），应用运行时不再需要它。
  serverExternalPackages: ['@tensorflow/tfjs-node'],
  output: 'standalone',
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
