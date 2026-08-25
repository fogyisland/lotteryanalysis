interface IconProps {
  name: 'check' | 'arrow-right' | 'github' | 'docs' | 'status' | 'menu';
  size?: number;
  className?: string;
}

const paths: Record<IconProps['name'], string> = {
  'check': 'M5 13l4 4L19 7',
  'arrow-right': 'M5 12h14m-7-7l7 7-7 7',
  'github': 'M12 2C6.48 2 2 6.48 2 12c0 4.42 2.87 8.17 6.84 9.5.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.07 0 0 .07-.07.07-.62 0-.62-.91-.62-2.52-.7-2.52-2.4 0-.53.32-1.02.84-1.38-.23-.54-.36-1.42.07-2.42 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02.43 1 .3 1.88.14 2.42.52.36.84.85.84 1.38 0 1.7-1.61 1.78-2.52 2.4-.16.16-.27.43-.07.62 0 0 .7 1.1 2.7 1.34v2.13c0 .27.16.58.67.5C19.13 20.17 22 16.42 22 12c0-5.52-4.48-10-10-10z',
  'docs': 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  'status': 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  'menu': 'M4 6h16M4 12h16M4 18h16',
};

export default function Icon({ name, size = 16, className = '' }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
