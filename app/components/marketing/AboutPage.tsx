import Link from 'next/link';
import Container from './Container';
import { SITE } from '../../../src/lib/marketing/meta';
import {
  ABOUT_FACTS,
  ABOUT_STACK,
  ABOUT_DATA,
  ABOUT_AUTHORS,
  ABOUT_CREDITS,
} from '../../../src/lib/marketing/about';
import styles from './AboutPage.module.css';

export default function AboutPage() {
  return (
    <>
      <section className={styles.hero}>
        <Container>
          <span className={styles.eyebrow}>关于</span>
          <h1 className={styles.title}>{SITE.name} · {SITE.tagline}</h1>
          <p className={styles.lead}>
            一个开源的彩票数据分析平台：把公开开奖数据、三种数理模型与 MCP 接口放在一处，
            让任何人都能审计数据、验证模型、把自己的 AI 客户端接进来。
          </p>
          <p className={styles.disclaimer}>
            本站仅提供历史开奖数据与概率模型输出，<strong>不涉及任何投注、支付或中奖承诺</strong>。
            彩票开奖为独立随机事件，所有预测仅供数据分析与娱乐交流。
          </p>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="about-facts">
        <Container>
          <h2 className={styles.heading} id="about-facts">项目简介</h2>
          <dl className={styles.facts}>
            {ABOUT_FACTS.map((fact) => (
              <div key={fact.label} className={styles.fact}>
                <dt className={styles.factLabel}>{fact.label}</dt>
                <dd className={styles.factValue}>
                  {fact.value}
                  {fact.note && <span className={styles.factNote}>{fact.note}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="about-stack">
        <Container>
          <h2 className={styles.heading} id="about-stack">技术栈</h2>
          <p className={styles.sectionLead}>每一项都选了「能自证」的方案。</p>
          <ul className={styles.stack}>
            {ABOUT_STACK.map((item) => (
              <li key={item.name} className={styles.stackItem}>
                <strong className={styles.stackName}>{item.name}</strong>
                <span className={styles.stackRole}>{item.role}</span>
              </li>
            ))}
          </ul>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="about-data">
        <Container>
          <h2 className={styles.heading} id="about-data">数据从哪来</h2>
          <dl className={styles.facts}>
            {ABOUT_DATA.map((fact) => (
              <div key={fact.label} className={styles.fact}>
                <dt className={styles.factLabel}>{fact.label}</dt>
                <dd className={styles.factValue}>
                  {fact.value}
                  {fact.note && <span className={styles.factNote}>{fact.note}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="about-people">
        <Container>
          <h2 className={styles.heading} id="about-people">作者与致谢</h2>
          <div className={styles.people}>
            <div className={styles.peopleCol}>
              <h3 className={styles.colTitle}>作者</h3>
              <ul className={styles.peopleList}>
                {ABOUT_AUTHORS.map((person) => (
                  <li key={person.name} className={styles.person}>
                    <strong className={styles.personName}>{person.name}</strong>
                    <span className={styles.personRole}>{person.role}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className={styles.peopleCol}>
              <h3 className={styles.colTitle}>致谢</h3>
              <ul className={styles.peopleList}>
                {ABOUT_CREDITS.map((person) => (
                  <li key={person.name} className={styles.person}>
                    <strong className={styles.personName}>{person.name}</strong>
                    <span className={styles.personRole}>{person.role}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Container>
      </section>

      <section className={styles.section}>
        <Container>
          <div className={styles.cta}>
            <h2 className={styles.ctaTitle}>一起把它做得更好</h2>
            <p className={styles.ctaBody}>
              代码与数据流程全部公开。提 Issue、提 PR，或者直接看源码 —— 都欢迎。
            </p>
            <div className={styles.ctaActions}>
              <a href={SITE.github} target="_blank" rel="noopener noreferrer" className={styles.ctaPrimary}>
                打开 GitHub 仓库 ↗
              </a>
              <Link href="/help" className={styles.ctaSecondary}>先看使用帮助</Link>
            </div>
          </div>
        </Container>
      </section>
    </>
  );
}
