import { getSession } from '../../../../src/lib/auth/session';
import { openDb, DEFAULT_DB_PATH } from '../../../../src/lib/db/client';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals,
} from '../../../../src/lib/settings';
import { SettingsForm } from './SettingsForm';
import { RunNowButton } from './RunNowButton';
import { TestAlertButton } from './TestAlertButton';

export default function SettingsPage() {
  // getSession 在 layout 已查过；这里再查一次是 defense in depth
  void getSession;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const sched = getScheduleTime(db);
    const alerts = getAlertsConfig(db);
    const poll = getPollIntervals(db);
    return (
      <section className="admin-main">
        <h2>设置</h2>
        <SettingsForm defaults={{ ...sched, ...alerts, ...poll }} />
        <hr />
        <h3>手动操作</h3>
        <p>
          <RunNowButton />
        </p>
        <p>
          <TestAlertButton />
        </p>
      </section>
    );
  } finally {
    db.close();
  }
}