import type { ReactNode } from 'react';
import './globals.css';

/**
 * 字体策略：使用系统字体栈而非 next/font/google。
 * next/font/google 在构建期下载字体，在 Turbopack + 受限网络环境下会失败
 * （@vercel/turbopack-next/internal/font/google/font 无法解析）。
 * 字体栈定义在 globals.css 的 --font-* 变量中，组件引用方式保持不变。
 */

export const metadata = {
  title: {
    default: '洛书数洛 · 九宫数理，洛书之美',
    template: '%s · 洛书数洛',
  },
  description: '开源彩票数据 + 数理预测平台，REST API + Web 控制台。贝叶斯、马尔可夫、LSTM 多模型融合预测。',
  applicationName: '洛书数洛',
  authors: [{ name: '洛书数洛' }],
  keywords: ['彩票', '数据', '预测', 'LSTM', 'REST API', '开源'],
  metadataBase: new URL('https://luoshu.dev'),
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    url: 'https://luoshu.dev',
    siteName: '洛书数洛',
  },
  twitter: { card: 'summary_large_image' },
};

export const viewport = {
  themeColor: '#0a0a0f',
  colorScheme: 'dark',
};

/**
 * 预水合主题脚本：在 React 接管前把用户上次选择的 data-theme 写回 <html>，
 * 避免深色页面闪白（FOUC）。必须同步执行、必须在 <head> 内、必须加 suppressHydrationWarning。
 */
const THEME_BOOTSTRAP = `(function(){try{var t=localStorage.getItem('theme');if(t)document.documentElement.setAttribute('data-theme',t)}catch(e){}})()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="zh-CN"
      data-theme="dark"
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body>
        <a className="skip-link" href="#main-content">跳到主内容</a>
        {children}
      </body>
    </html>
  );
}
