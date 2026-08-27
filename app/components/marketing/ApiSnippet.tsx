import Container from './Container';
import styles from './ApiSnippet.module.css';

const SNIPPETS = [
  {
    lang: 'curl',
    code: `curl https://api.luoshu.dev/draws \\
  -H "Authorization: Bearer $KEY"`,
  },
  {
    lang: 'JavaScript',
    code: `import { Luoshu } from '@luoshu/sdk';
const client = new Luoshu({ apiKey: process.env.LUOSHU_KEY });
const draws = await client.draws.list({ game: 'ssq' });`,
  },
  {
    lang: 'Python',
    code: `from luoshu import Luoshu
client = Luoshu(api_key=os.environ["LUOSHU_KEY"])
draws = client.draws.list(game="ssq")`,
  },
];

export default function ApiSnippet() {
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>5 行代码接入</h2>
        <div className={styles.tabs}>
          {SNIPPETS.map((s, i) => (
            <details key={s.lang} open={i === 0} className={styles.tab}>
              <summary className={styles.tabLabel}>{s.lang}</summary>
              <pre className={styles.code}><code>{s.code}</code></pre>
            </details>
          ))}
        </div>
        <p className={styles.more}>
          <a href="/docs/quickstart">查看完整文档 →</a>
        </p>
      </Container>
    </section>
  );
}