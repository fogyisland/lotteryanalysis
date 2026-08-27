import Container from './Container';
import Card from './Card';
import styles from './Features.module.css';

const FEATURES = [
  { title: '多模型融合', desc: '贝叶斯 + 马尔可夫 + LSTM 深度学习三种模型加权融合', icon: '◐' },
  { title: '完全开源', desc: 'Apache 2.0 协议，代码与数据透明可审计', icon: '◇' },
  { title: '即时 API', desc: 'REST 接口 < 100ms 响应，Bearer Token 认证', icon: '◈' },
  { title: '隐私保护', desc: '无账号也能用，不收集任何用户隐私数据', icon: '○' },
];

export default function Features() {
  return (
    <section className={styles.features}>
      <Container>
        <h2 className={styles.heading}>为什么选洛书数洛</h2>
        <div className={styles.grid}>
          {FEATURES.map((f) => (
            <Card key={f.title} className={styles.card}>
              <div className={styles.icon}>{f.icon}</div>
              <h3 className={styles.title}>{f.title}</h3>
              <p className={styles.desc}>{f.desc}</p>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}