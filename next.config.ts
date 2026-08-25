import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3', '@tensorflow/tfjs-node'],
  output: 'standalone',
};

export default nextConfig;
