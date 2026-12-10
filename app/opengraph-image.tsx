import { ImageResponse } from 'next/og';
import { pool } from '../src/lib/db/client';
import { getSiteConfig } from '../src/lib/settings';

export const alt = '洛书数洛 · 九宫数理，洛书之美';
export const size = { width: 1280, height: 640 };
export const contentType = 'image/png';

/**
 * 动态渲染：分享图上的站点名来自 settings.site，静态烘焙的话会固定在构建那一刻，
 * 初始化向导改完网站名后分享图还是旧名。按请求渲染（社交平台每次抓取才渲染一次）。
 */
export const dynamic = 'force-dynamic';

export default async function OpengraphImage() {
  const site = await getSiteConfig(pool);
  const siteName = site.name;
  const tagline = site.tagline;
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: '#0a0a0f',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#e8e8ed',
          padding: 80,
        }}
      >
        <div
          style={{
            fontSize: 96,
            fontWeight: 700,
            color: '#d4af37',
            fontFamily: 'serif',
            marginBottom: 24,
          }}
        >
          {siteName}
        </div>
        <div
          style={{
            fontSize: 36,
            color: '#5fb8d4',
            marginBottom: 16,
          }}
        >
          {tagline}
        </div>
        <div style={{ fontSize: 24, color: '#8a8a92' }}>
          开源彩票数据 + 数理预测 · REST API + Web 控制台
        </div>
      </div>
    ),
    { ...size },
  );
}