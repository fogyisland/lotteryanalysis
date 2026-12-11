import type { Metadata } from 'next';
import HelpPage from '../../components/marketing/HelpPage';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '使用帮助',
  description: '洛书数洛的使用帮助：快速开始、功能地图、数据与预测说明、MCP 接入指引。',
};

export default function Page() {
  return <HelpPage />;
}
