import Container from './Container';
import styles from './ApiSnippet.module.css';
import { SITE } from '../../../src/lib/marketing/meta';

const SNIPPETS = [
  {
    lang: 'HTTP / curl',
    code: `# 令牌在「个人空间 → MCP 令牌」页生成（默认 90 天有效）
curl http://localhost:6660/api/mcp \\
  -H "Authorization: Bearer <你的令牌>" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
  },
  {
    lang: 'Claude Desktop',
    code: `{
  "mcpServers": {
    "lottery": {
      "type": "http",
      "url": "https://your-domain/api/mcp",
      "headers": {
        "Authorization": "Bearer <你在个人空间生成的令牌>"
      }
    }
  }
}`,
  },
  {
    lang: 'MCP 工具',
    code: `查询级令牌（所有账号都有）：
• lottery_list_games
• lottery_get_latest_draws
• lottery_get_draw
• lottery_analyze_frequency
• lottery_predict

管理级令牌（仅管理员）：
• lottery_trigger_collection
• lottery_get_jobs
• lottery_send_wecom_notification

完整接入说明见 docs/mcp.md`,
  },
];

export default function ApiSnippet() {
  return (
    <section className={styles.section} id="api">
      <Container>
        <h2 className={styles.heading}>连接你的 AI 客户端</h2>
        <div className={styles.tabs}>
          {SNIPPETS.map((s, i) => (
            <details key={s.lang} open={i === 0} className={styles.tab}>
              <summary className={styles.tabLabel}>{s.lang}</summary>
              <pre className={styles.code}><code>{s.code}</code></pre>
            </details>
          ))}
        </div>
        <p className={styles.more}>
          <a href={`${SITE.github}/blob/main/docs/mcp.md`} target="_blank" rel="noopener noreferrer">查看接入说明 →</a>
        </p>
      </Container>
    </section>
  );
}
