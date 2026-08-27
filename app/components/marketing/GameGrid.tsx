import Link from 'next/link';
import Container from './Container';
import Card from './Card';
import GameLogo from './GameLogo';
import { SITE } from '../../../src/lib/marketing/meta';
import styles from './GameGrid.module.css';

export default function GameGrid() {
  return (
    <section className={styles.section}>
      <Container>
        <h2 className={styles.heading}>支持的彩种</h2>
        <div className={styles.grid}>
          {SITE.games.map((g) => (
            <Card key={g.code} href={`/game/${g.code}`} hoverable className={styles.card}>
              <GameLogo code={g.code} size={48} />
              <h3 className={styles.name}>{g.name}</h3>
              <p className={styles.code}>{g.code.toUpperCase()}</p>
              <Link href={`/game/${g.code}/predict`} className={styles.predict}>预测 →</Link>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}