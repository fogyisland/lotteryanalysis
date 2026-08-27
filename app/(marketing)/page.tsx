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
