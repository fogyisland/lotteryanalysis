import Link from 'next/link';

// 404：比 Next 内置页面多给几条「可能你想去的地方」。
// 站内链接集中在个人空间与后台，直接列出来比让用户自己猜路径有用。
export default function NotFound() {
  return (
    <main id="main-content" className="fallback-shell">
      <div className="fallback-card">
        <h1 className="fallback-title">找不到这个页面</h1>
        <p className="fallback-text">
          地址可能拼错了，或者对应的彩种/期号不存在。下面的入口是站内主要页面。
        </p>
        <div className="fallback-actions">
          <Link className="fallback-button" href="/app">
            个人空间
          </Link>
          <Link className="fallback-link" href="/app/games">
            彩种列表
          </Link>
          <Link className="fallback-link" href="/">
            首页
          </Link>
        </div>
      </div>
    </main>
  );
}
