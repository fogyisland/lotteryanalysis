'use client';

import { useState } from 'react';
import Container from './Container';
import styles from './Faq.module.css';

interface FaqItem { q: string; a: string; }

export default function Faq({ items }: { items: FaqItem[] }) {
  const [openIdx, setOpenIdx] = useState<number | null>(0);
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>常见问题</h2>
        <div className={styles.list}>
          {items.map((item, i) => (
            <details
              key={i}
              open={openIdx === i}
              onClick={(e) => {
                e.preventDefault();
                setOpenIdx(openIdx === i ? null : i);
              }}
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