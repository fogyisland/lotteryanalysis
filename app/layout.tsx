import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import './globals.css';
import { getSiteConfigCached } from './lib/site';

/**
 * 字体策略：使用系统字体栈而非 next/font/google。
 * next/font/google 在构建期下载字体，在 Turbopack + 受限网络环境下会失败
 * （@vercel/turbopack-next/internal/font/google/font 无法解析）。
 * 字体栈定义在 globals.css 的 --font-* 变量中，组件引用方式保持不变。
 */

/**
 * 站点元数据：网站名称与介绍来自 settings.site（初始化向导第 ③ 页可改）。
 *
 * 用 generateMetadata 而不是静态导出：名称是运行时配置，静态导出就固定住了。
 * 数据库连不上时（还没初始化）回退到默认名，页面照常渲染。
 */
export async function generateMetadata(): Promise<Metadata> {
  // 同一请求内只查一次库（各分区布局 / 登录页也读站点名，见 app/lib/site.ts）。
  const site = await getSiteConfigCached();
  const name = site.name || '洛书数洛';
  const tagline = site.tagline || '九宫数理，洛书之美';
  return {
    title: {
      default: `${name} · ${tagline}`,
      template: `%s · ${name}`,
    },
    description: '开源彩票数据 + 数理预测平台，REST API + Web 控制台。贝叶斯、马尔可夫、LSTM 多模型融合预测。',
    applicationName: name,
    authors: [{ name }],
    keywords: ['彩票', '数据', '预测', 'LSTM', 'REST API', '开源'],
    metadataBase: new URL('https://luoshu.dev'),
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      url: 'https://luoshu.dev',
      siteName: name,
    },
    twitter: { card: 'summary_large_image' },
  };
}

export const viewport = {
  themeColor: '#0b1011',
};

/**
 * 预水合主题脚本：在 React 接管前把用户上次选择的 data-theme 写回 <html>，
 * 同步 theme-color 元信息，避免深色页面闪白（FOUC）。必须同步执行、必须在
 * <head> 内、必须加 suppressHydrationWarning。
 *
 * 颜色与 globals.css 的四个主题 --bg 保持一致。
 */
const THEME_BOOTSTRAP =
  `(function(){try{` +
  `var c={dark:'#0b1011',light:'#f2f4f1',ocean:'#08191d',forest:'#0b1711'};` +
  `var t=localStorage.getItem('theme');` +
  `if(t&&c[t])document.documentElement.setAttribute('data-theme',t);` +
  `var apply=function(){var cur=document.documentElement.getAttribute('data-theme')||'dark';` +
  `var m=document.querySelector('meta[name="theme-color"]');if(m&&c[cur])m.setAttribute('content',c[cur]);};` +
  `apply();if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',apply);` +
  `}catch(e){}})()`;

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
