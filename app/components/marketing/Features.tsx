import Container from './Container';
import Card from './Card';
import styles from './Features.module.css';

const FEATURES = [
  { title: '多维历史分析', desc: '从频次、遗漏、结构、走势等角度回看开奖分布', icon: 'chart' },
  { title: '模型实验', desc: '比较贝叶斯、马尔可夫与 LSTM 的号码评分', icon: 'model' },
  { title: 'MCP 接入', desc: '通过受保护的 HTTP MCP 端点连接 AI 客户端', icon: 'mcp' },
  { title: '开源可审计', desc: 'Apache 2.0 协议，算法实现与数据流程公开', icon: 'open' },
];

function FeatureIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    chart: 'M4 18V6m0 12h16M7 14l3-4 3 2 5-6',
    model: 'M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8m0-12.8-2.8 2.8m-7.2 7.2-2.8 2.8',
    mcp: 'M8 7h8M8 12h8M8 17h5M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z',
    open: 'M12 3 4 7v5c0 5 3.4 8 8 9 4.6-1 8-4 8-9V7l-8-4Zm-3 9 2 2 4-4',
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}

export default function Features() {
  return (
    <section className={styles.features}>
      <Container>
        <h2 className={styles.heading}>为什么选洛书数洛</h2>
        <div className={styles.grid}>
          {FEATURES.map((f) => (
            <Card key={f.title} className={styles.card}>
              <div className={styles.icon}><FeatureIcon name={f.icon} /></div>
              <h3 className={styles.title}>{f.title}</h3>
              <p className={styles.desc}>{f.desc}</p>
            </Card>
          ))}
        </div>
      </Container>
    </section>
  );
}
