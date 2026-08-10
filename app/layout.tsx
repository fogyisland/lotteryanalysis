import type { ReactNode } from 'react';
import { GAMES } from './lib/games';
import './globals.css';

export const metadata = {
  title: '中国彩票历史数据',
  description: '主要彩种全量历史开奖记录（2003+）',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh">
      <body>
        <header className="app">
          <div className="container">
            <h1>中国彩票历史数据</h1>
            <nav className="games">
              <a href="/">首页</a>
              {GAMES.map((g) => (
                <a key={g.code} href={`/game/${g.code}`}>{g.name}</a>
              ))}
            </nav>
          </div>
        </header>
        <main className="container">{children}</main>
      </body>
    </html>
  );
}
