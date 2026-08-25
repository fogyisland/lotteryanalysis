import type { ReactNode } from 'react';
import { Inter, Noto_Serif_SC, Noto_Sans_SC, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Noto_Serif_SC({ subsets: ['latin'], weight: ['400', '700'], variable: '--font-noto-serif', display: 'swap' });
const sans = Noto_Sans_SC({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-noto-sans', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains', display: 'swap' });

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

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" className={`${inter.variable} ${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}