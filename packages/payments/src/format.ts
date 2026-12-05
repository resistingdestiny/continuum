/**
 * Format an integer base-unit amount as a decimal string. Never uses floats:
 * a tinybar count divided by 1e8 in IEEE-754 loses low digits past ~2^53.
 */
export function formatBaseUnits(amount: bigint | string, decimals: number): string {
  const n = typeof amount === "bigint" ? amount : BigInt(amount);
  if (decimals < 0 || !Number.isInteger(decimals)) throw new Error("decimals must be a non-negative integer");
  const neg = n < 0n;
  const a = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  const frac = (a % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const body = frac ? `${whole}.${frac}` : whole.toString();
  return neg ? `-${body}` : body;
}
