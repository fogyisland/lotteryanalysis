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
          <div className={styles.copy}>
            <p className={styles.kicker}>开放数据 · 可复现分析 · 多模型实验</p>
            <h1 className={styles.title}>九宫数理<br />洛书之美</h1>
            <p className={styles.subtitle}>
              用清晰的数据看见开奖历史，用可解释的模型探索号码规律。
              不承诺结果，只提供透明、可验证的分析工具。
            </p>
            <div className={styles.ctas}>
              <Link href="/app"><Button variant="primary" size="lg">进入个人空间</Button></Link>
              <a href={`${SITE.github}`} target="_blank" rel="noopener noreferrer" className={styles.secondaryCta}>
                查看开源代码
              </a>
            </div>
            <div className={styles.facts} aria-label="平台信息">
              <span><strong>08</strong> 个彩种</span>
              <span><strong>03</strong> 类统计模型</span>
              <span><strong>Apache 2.0</strong> 开源协议</span>
            </div>
          </div>
          <div className={styles.diagram} aria-label="洛书九宫图：每行、每列及对角线之和为十五">
            <div className={styles.diagramHead}>
              <span>洛书九宫</span>
              <span>传统数理结构</span>
            </div>
            <div className={styles.square} aria-hidden="true">
              {[4, 9, 2, 3, 5, 7, 8, 1, 6].map((n, i) => (
                <span key={n} className={i === 4 ? styles.center : ''}>{n}</span>
              ))}
            </div>
            <p>纵横相加，皆为十五</p>
          </div>
        </div>
      </Container>
    </section>
  );
}
