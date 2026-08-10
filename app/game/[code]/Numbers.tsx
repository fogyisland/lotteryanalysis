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
      {main.map((n) => <span key={n} className="ball">{n}</span>)}
      {hasSpecial && special.map((n) => <span key={`s${n}`} className="ball special">{n}</span>)}
    </span>
  );
}
