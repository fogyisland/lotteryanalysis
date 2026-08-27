import Link from 'next/link';
import Container from './Container';
import Button from './Button';
import styles from './PricingBlock.module.css';

export default function PricingBlock() {
  return (
    <section className={styles.section}>
      <Container>
        <div className={styles.card}>
          <h2 className={styles.heading}>完全免费</h2>
          <ul className={styles.list}>
            <li>✓ 不限 API key</li>
            <li>✓ 不限调用量</li>
            <li>✓ 可保存偏好</li>
            <li>✓ 完全开源透明</li>
          </ul>
          <Link href="/game"><Button variant="primary" size="lg">免费开始 →</Button></Link>
        </div>
      </Container>
    </section>
  );
}