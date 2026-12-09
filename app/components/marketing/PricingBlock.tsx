import Link from 'next/link';
import Container from './Container';
import Button from './Button';
import styles from './PricingBlock.module.css';

export default function PricingBlock() {
  return (
    <section className={styles.section}>
      <Container>
        <div className={styles.card}>
          <h2 className={styles.heading}>开源、透明、可自托管</h2>
          <ul className={styles.list}>
            <li>✓ 历史开奖数据可浏览</li>
            <li>✓ 多维统计与模型实验</li>
            <li>✓ MCP 工具可接入 AI 客户端</li>
            <li>✓ Apache 2.0 开源协议</li>
          </ul>
          <Link href="/app"><Button variant="primary" size="lg">进入个人空间</Button></Link>
        </div>
      </Container>
    </section>
  );
}
