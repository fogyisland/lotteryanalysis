import type { Metadata } from 'next';
import AboutPage from '../../components/marketing/AboutPage';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '关于',
  description: '关于洛书数洛：项目简介、技术栈、数据来源、作者与致谢、开源许可。',
};

export default function Page() {
  return <AboutPage />;
}
