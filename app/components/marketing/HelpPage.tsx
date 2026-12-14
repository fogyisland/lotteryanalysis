import Link from 'next/link';
import Container from './Container';
import Card from './Card';
import Faq from './Faq';
import { readFaq } from '../../../src/lib/marketing/content';
import {
  HELP_STEPS,
  HELP_MODULES,
  HELP_SECTIONS,
  type HelpModule,
} from '../../../src/lib/marketing/help';
import styles from './HelpPage.module.css';

const ICON_PATHS: Record<HelpModule['icon'], string> = {
  data: 'M4 19V5m0 14h16M7 15l3-5 3 3 4-7',
  model: 'M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2m0-12-2 2M8 16l-2 2',
  mcp: 'M8 7h8M8 12h8M8 17h5M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z',
  space: 'M4 20v-6m5 6V9m5 11V4m5 16v-9',
  admin: 'M12 3l8 4v5c0 5-3.4 8.5-8 9-4.6-.5-8-4-8-9V7l8-4Z',
  backup: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7',
};

function ModuleIcon({ name }: { name: HelpModule['icon'] }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

export default function HelpPage() {
  const faq = readFaq();

  return (
    <>
      <section className={styles.hero}>
        <Container>
          <span className={styles.eyebrow}>使用帮助</span>
          <h1 className={styles.title}>这一页说清楚：这个站能干什么，怎么用</h1>
          <p className={styles.lead}>
            洛书数洛把公开开奖数据、三种数理模型与 MCP 接口放在一起。
            先按下面的三步跑通一遍，再按需查对应章节。
          </p>
          <ul className={styles.toc} aria-label="本页目录">
            <li><a href="#help-steps">快速开始</a></li>
            <li><a href="#help-modules">功能地图</a></li>
            <li><a href="#help-guide">使用指引</a></li>
            {HELP_SECTIONS.map((section) => (
              <li key={section.id}><a href={`#${section.id}`}>{section.title}</a></li>
            ))}
            <li><a href="#faq">常见问题</a></li>
          </ul>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="help-steps">
        <Container>
          <h2 className={styles.heading} id="help-steps">快速开始</h2>
          <div className={styles.steps}>
            {HELP_STEPS.map((step, i) => (
              <div key={step.title} className={styles.step}>
                <span className={styles.stepIndex}>{i + 1}</span>
                <div>
                  <h3 className={styles.stepTitle}>{step.title}</h3>
                  <p className={styles.stepBody}>{step.body}</p>
                </div>
              </div>
            ))}
          </div>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="help-modules">
        <Container>
          <h2 className={styles.heading} id="help-modules">功能地图</h2>
          <p className={styles.sectionLead}>六大模块，点标题直接进。</p>
          <div className={styles.grid}>
            {HELP_MODULES.map((mod) => (
              <Card key={mod.id} href={mod.href} className={styles.card} hoverable>
                <div className={styles.icon}><ModuleIcon name={mod.icon} /></div>
                <h3 className={styles.cardTitle}>{mod.title}</h3>
                <p className={styles.cardDesc}>{mod.desc}</p>
                <span className={styles.cardLink}>{mod.hrefLabel} →</span>
              </Card>
            ))}
          </div>
        </Container>
      </section>

      <section className={styles.section} aria-labelledby="help-guide">
        <Container>
          <h2 className={styles.heading} id="help-guide">使用指引</h2>
          <div className={styles.guideList}>
            {HELP_SECTIONS.map((section) => (
              <article key={section.id} className={styles.guide} id={section.id}>
                <h3 className={styles.guideTitle}>{section.title}</h3>
                {section.lead && <p className={styles.guideLead}>{section.lead}</p>}
                <dl className={styles.entries}>
                  {section.entries.map((entry) => (
                    <div key={entry.title} className={styles.entry}>
                      <dt className={styles.entryTitle}>{entry.title}</dt>
                      <dd className={styles.entryBody}>{entry.body}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        </Container>
      </section>

      <Faq items={faq.items} id="faq" />

      <section className={styles.section}>
        <Container>
          <div className={styles.cta}>
            <h2 className={styles.ctaTitle}>还是没找到答案？</h2>
            <p className={styles.ctaBody}>
              在 GitHub 上提 Issue 或 Pull Request：新数据源、模型改进、界面与文档都欢迎。
            </p>
            <div className={styles.ctaActions}>
              <Link href="/app/mcp" className={styles.ctaPrimary}>生成 MCP 令牌</Link>
              <Link href="/app" className={styles.ctaSecondary}>进入个人空间</Link>
            </div>
          </div>
        </Container>
      </section>
    </>
  );
}
