const HAVE = [["Everyday", "3,482.15"], ["Rainy day", "18,900.00"], ["Brokerage USD", "29,120.44"], ["Cash AED", "366.77"]];
const OWE = [["Credit card", "−1,652.00"], ["Car loan", "−2,000.00"]];

function Line({ label, amount }: { label: string; amount: string }) {
  return (
    <div className="flex items-end gap-1.5 py-0.5">
      <span>{label}</span>
      <i className="leader" />
      <span>{amount}</span>
    </div>
  );
}

/** Marketing artwork with invented figures. Real amounts always go through <Money/>. */
export function ReceiptTape({ className = "" }: { className?: string }) {
  return (
    <div className={`torn num bg-card px-5 pt-5 pb-8 text-xs text-card-foreground ${className}`}>
      <div className="text-center font-display text-xl font-extrabold">Your net worth</div>
      <div className="text-center text-muted-foreground">Example · EUR</div>
      <div className="mt-3 border-t-2 border-dashed pt-2 font-semibold">YOU HAVE</div>
      {HAVE.map(([l, a]) => <Line key={l} label={l!} amount={a!} />)}
      <div className="mt-2 font-semibold">YOU OWE</div>
      <div className="text-negative">{OWE.map(([l, a]) => <Line key={l} label={l!} amount={a!} />)}</div>
      <div className="mt-3 border-t-2 border-dashed border-foreground pt-2 font-semibold">TOTAL</div>
      <div className="text-right text-2xl font-semibold">€48,217.36</div>
      <div className="text-right text-positive">▲ 1,204.10 (2.6%)</div>
      <div className="mt-3 text-center text-muted-foreground">No refunds.</div>
    </div>
  );
}
