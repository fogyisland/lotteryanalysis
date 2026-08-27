import Link from 'next/link';
import Button from './Button';
import Container from './Container';
import { SITE } from '../../../src/lib/marketing/meta';
import styles from './Hero.module.css';

export default function Hero() {
  return (
    <section className={styles.hero}>
      <Container>
        <div className={styles.inner}>
          <h1 className={styles.title}>{SITE.tagline}</h1>
          <p className={styles.taglineEn}>{SITE.taglineEn}</p>
          <p className={styles.subtitle}>{SITE.description}</p>
          <div className={styles.ctas}>
            <Link href="/game"><Button variant="primary" size="lg">立即开始 →</Button></Link>
            <Link href="/docs"><Button variant="ghost" size="lg">查看 API 文档</Button></Link>
          </div>
          <div className={styles.stats}>
            <div className={styles.stat}><strong>271K+</strong> 历史数据</div>
            <div className={styles.stat}><strong>8</strong> 彩种</div>
            <div className={styles.stat}><strong>LSTM</strong> 深度预测</div>
            <div className={styles.stat}><strong>完全开源</strong> Apache 2.0</div>
          </div>
        </div>
      </Container>
    </section>
  );
}