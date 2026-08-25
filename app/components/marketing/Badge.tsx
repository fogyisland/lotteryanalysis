import type { ReactNode } from 'react';
import styles from './Badge.module.css';

type Variant = 'jade' | 'gold' | 'crimson' | 'emerald' | 'amber';

export default function Badge({ children, variant = 'jade' }: { children: ReactNode; variant?: Variant }) {
  return <span className={`${styles.badge} ${styles[variant]}`}>{children}</span>;
}
