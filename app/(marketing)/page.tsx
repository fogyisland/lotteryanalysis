import Hero from '../components/marketing/Hero';
import Features from '../components/marketing/Features';
import GameGrid from '../components/marketing/GameGrid';
import ApiSnippet from '../components/marketing/ApiSnippet';
import PricingBlock from '../components/marketing/PricingBlock';
import Faq from '../components/marketing/Faq';
import { readFaq } from '../../src/lib/marketing/content';

export const metadata = {
  title: '九宫数理，洛书之美',
  description: '开源彩票数据 + 数理预测，REST API + Web 控制台。',
};

/**
 * 强制动态渲染。
 *
 * 页面本身是纯静态的（读本地内容，不查库），但**根布局的 generateMetadata 会查
 * settings.site 取网站名** —— 静态页会在构建期把标题烘焙成构建那一刻的名字，
 * 初始化向导第 ③ 页改完网站名后，首页标题还是旧名，要等下次重新构建才对。
 *
 * 改成动态后每次请求取一次当前配置（一次 settings 读，毫秒级），换来「改完立刻生效」。
 */
export const dynamic = 'force-dynamic';

export default function HomePage() {
  const { items: faqItems } = readFaq();
  return (
    <>
      <Hero />
      <Features />
      <GameGrid />
      <ApiSnippet />
      <PricingBlock />
      <Faq items={faqItems} />
    </>
  );
}
