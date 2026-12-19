import type { ReactNode } from 'react';
import Link from 'next/link';
import styles from './Card.module.css';

interface CardProps {
  children: ReactNode;
  href?: string;
  className?: string;
  hoverable?: boolean;
}

export default function Card({ children, href, className = '', hoverable = false }: CardProps) {
  const cls = `${styles.card} ${hoverable ? styles.hoverable : ''} ${className}`;
  if (href) {
    if (href.startsWith('/') || href.startsWith('#')) {
      return <Link href={href} className={cls}>{children}</Link>;
    }
    return <a href={href} className={cls}>{children}</a>;
  }
  return <div className={cls}>{children}</div>;
}
