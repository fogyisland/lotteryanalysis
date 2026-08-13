export default function Numbers({
  main,
  special,
  hasSpecial,
}: {
  main: string[];
  special: string[];
  hasSpecial: boolean;
}) {
  return (
    <span>
      {main.map((n, i) => <span key={`${i}-${n}`} className="ball">{n}</span>)}
      {hasSpecial && special.map((n, i) => <span key={`s${i}-${n}`} className="ball special">{n}</span>)}
    </span>
  );
}
