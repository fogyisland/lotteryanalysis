import type { NextConfig } from 'next';

const isProd = process.env.NODE_ENV === 'production';

/**
 * 内容安全策略。
 *
 * 为什么是「self + unsafe-inline」而不是官方文档里的 nonce + strict-dynamic：
 *   · 本项目根布局里有一段**必须在 hydration 之前**同步执行的主题脚本
 *     （app/layout.tsx 的 THEME_BOOTSTRAP），Next 自身的内联 bootstrap 也是
 *     内联脚本；nonce 方案要求所有渲染都是动态的、并给每个内联脚本打标，
 *     改造面大且一旦漏掉就是「整站白屏」。
 *   · 这里的目标是**收敛出站面**：不许加载第三方脚本、不许把数据发到外域
 *     （connect-src 'self'）、不许被 iframe 嵌套（frame-ancestors 'none'）、
 *     不许用 object/embed。这四条已经挡住绝大多数「注入后被外带」与点击劫持。
 * `upgrade-insecure-requests` / HSTS 只在生产加：开发机是 http://localhost，
 * 加了会把本地静态资源与页面强行升级成 https，直接把 dev 弄坏。
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // 开发期 React 用 eval 还原服务端调用栈（生产不用），少了它 dev 一片报错。
  isProd ? "script-src 'self' 'unsafe-inline'" : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // 开发期 HMR 走 ws://localhost:6660，'self' 在部分浏览器不覆盖 ws 协议。
  isProd ? "connect-src 'self'" : "connect-src 'self' ws: wss:",
  "media-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join('; ');

/** 除了 CSP 之外的通用安全响应头（对所有路径生效，含静态资源）。 */
const BASE_SECURITY_HEADERS = [
  // 禁止 MIME 嗅探：把 .log/CSV/JSON 当 HTML 执行是最常见的「下载变 XSS」路径。
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // 双保险：老浏览器不认 CSP 的 frame-ancestors，认这个。
  { key: 'X-Frame-Options', value: 'DENY' },
  // 跨站跳转时不泄露完整路径（后台 URL 里偶尔带 token/期号）。
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // 站点不需要这些浏览器能力，关掉以减少攻击面。
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
  // HSTS 只在生产：本地 http://localhost 收到 HSTS 会让同机的其它站点也被迫 https。
  ...(isProd
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
    : []),
];

const nextConfig: NextConfig = {
  // 不暴露 `X-Powered-By: Next.js` —— 少给扫描器一条「这是 Next 应用」的线索。
  poweredByHeader: false,
  // better-sqlite3 只被一次性迁移脚本 scripts/migrate-sqlite-to-mysql.ts 用到
  // （在 optionalDependencies 里，装不上也不影响运行）。
  // @tensorflow/tfjs-node 也在 optionalDependencies 里：npm ci 默认会装，
  // 平台不支持或下载失败时被 npm 跳过，运行时自动退回纯 JS 后端。
  serverExternalPackages: ['@tensorflow/tfjs-node'],
  // 跳过构建期的**类型检查**。
  //
  // 为什么：服务器默认用 `npm ci` 部署（tfjs-node 随可选依赖一起装）；
  // 走 `npm ci --omit=optional` 的纯 JS 兜底路径时，**TypeScript 7 是原生
  // （Go）实现，它的平台二进制（@typescript/typescript-linux-x64 等）也是
  // optionalDependencies** —— 会被一起跳过，于是构建期跑 tsc 时报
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
  // 不排除的话，本地一次构建就能把 70 MB+ 的 data/raw 打进产物，
  // 服务器上每次重新构建都会再胀一圈。
  outputFileTracingExcludes: {
    '*': ['data/**/*', 'test/**/*', 'Up/**/*'],
  },
  /**
   * 安全响应头。
   *
   * `/api/*` 也走这条规则：JSON/ZIP/CSV 响应同样需要 nosniff，否则浏览器可能
   * 把上传回来的内容当页面渲染（存储型 XSS 的经典入口）。
   */
  async headers() {
    return [
      {
        source: '/:path*',
        headers: BASE_SECURITY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
