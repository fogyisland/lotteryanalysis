import Container from './Container';
import styles from './Faq.module.css';

interface FaqItem { q: string; a: string; }

export default function Faq({ items, id }: { items: FaqItem[]; id?: string }) {
  return (
    <section className={styles.section} id={id}>
      <Container>
        <h2 className={styles.heading}>常见问题</h2>
        <div className={styles.list}>
          {items.map((item, i) => (
            <details
              key={i}
              open={i === 0}
              className={styles.item}
            >
              <summary className={styles.q}>{item.q}</summary>
              <p className={styles.a}>{item.a}</p>
            </details>
          ))}
        </div>
      </Container>
    </section>
  );
}
