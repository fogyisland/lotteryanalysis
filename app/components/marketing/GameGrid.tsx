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
        <div className={styles.headingRow}>
          <div>
            <h2 className={styles.heading}>支持的彩种</h2>
            <p className={styles.subheading}>覆盖中国福利彩票与中国体育彩票的 8 个主要玩法</p>
          </div>
          <div className={styles.legend}>
            <span><i className={styles.dotWelfare} />福彩 4 种</span>
            <span><i className={styles.dotSports} />体彩 4 种</span>
          </div>
        </div>
        <div className={styles.grid}>
          {SITE.games.map((g) => (
            <Card key={g.code} hoverable className={styles.card}>
              <div className={styles.cardTop}>
                <span className={`${styles.category} ${g.category === '体彩' ? styles.sports : styles.welfare}`}>
                  {g.category}
                </span>
              </div>
              <GameLogo code={g.code} size={48} />
              <h3 className={styles.name}>{g.name}</h3>
              <p className={styles.code}>{g.code.toUpperCase()}</p>
              <Link href={`/app/games/${g.code}`} className={styles.predict}>查看开奖记录 <span aria-hidden="true">→</span></Link>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}
