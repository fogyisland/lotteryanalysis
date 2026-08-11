import type { ReactNode } from 'react';

export const metadata = {
  title: '后台管理 · 中国彩票历史数据',
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <span className="admin-badge">后台管理</span>
        <h2 style={{ margin: 0 }}>采集与数据</h2>
      </div>
      {children}
    </>
  );
}
