import { redirect } from 'next/navigation';
import { pool } from '../../../src/lib/db/client';
import { countUsers } from '../../../src/lib/auth/users';
import { getSession } from '../../../src/lib/auth/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  // 已登录 → 直接进 /admin
  const session = await getSession();
  if (session) redirect('/admin');

  const mode = (await countUsers(pool)) === 0 ? 'register' : 'signin';
  return (
    <div className="login-container">
      <LoginForm mode={mode} />
    </div>
  );
}
