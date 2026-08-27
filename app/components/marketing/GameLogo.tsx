const COLORS: Record<string, string> = {
  ssq: '#c1272d',
  '3d': '#5fb8d4',
  dlt: '#d4af37',
  pl3: '#5acf8e',
  pl5: '#5fb8d4',
  qxc: '#d4af37',
  kl8: '#c1272d',
  qlc: '#5acf8e',
};

export default function GameLogo({ code, size = 32 }: { code: string; size?: number }) {
  const color = COLORS[code] ?? '#8a8a92';
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="14" fill="none" stroke={color} strokeWidth="2" />
      <text
        x="16"
        y="21"
        textAnchor="middle"
        fill={color}
        fontSize="14"
        fontWeight="700"
        fontFamily="serif"
      >
        {code.toUpperCase()}
      </text>
    </svg>
  );
}