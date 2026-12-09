import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // better-sqlite3 只被一次性迁移脚本 scripts/migrate-sqlite-to-mysql.ts 用到
  // （已降为 optionalDependencies），应用运行时不再需要它。
  serverExternalPackages: ['@tensorflow/tfjs-node'],
  output: 'standalone',
};

export default nextConfig;
