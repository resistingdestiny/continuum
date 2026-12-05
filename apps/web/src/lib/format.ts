/** Formatting helpers for addresses, hashes, amounts and times. */

/** Truncate a long identifier in the middle: 0x1234…abcd */
export function truncMiddle(value: string, head = 8, tail = 6): string {
  if (!value) return "";
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Format tinybars (decimal string) as a human HBAR amount, no floats. */
export function formatHbar(tinybars: string): string {
  const t = BigInt(tinybars || "0");
  const neg = t < 0n;
  const a = neg ? -t : t;
  const whole = a / 100_000_000n;
  const frac = (a % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Format base units with a given decimal count as a plain decimal string. */
export function formatBaseUnits(amount: string, decimals: number, asset: string, maxFrac?: number): string {
  let t = BigInt(amount || "0");
  if (maxFrac !== undefined && maxFrac < decimals) {
    // Round half up to maxFrac digits (display only; the ledger keeps exact base units).
    const step = 10n ** BigInt(decimals - maxFrac);
    const sign = t < 0n ? -1n : 1n;
    t = sign * (((sign * t) + step / 2n) / step) * step;
  }
  const neg = t < 0n;
  const a = neg ? -t : t;
  const d = BigInt(decimals);
  const whole = a / 10n ** d;
  const frac = decimals > 0
    ? (a % 10n ** d).toString().padStart(decimals, "0").replace(/0+$/, "")
    : "";
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""} ${asset}`;
}

/** Clock time only, for "read live at HH:MM:SS". */
export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

/** Date and time in UTC, for replay banners. Example: 5 Dec 2026, 14:03:01 UTC. */
export function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-GB", { hour12: false, timeZone: "UTC" });
  return `${date}, ${time} UTC`;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", { hour12: false });
}

export function timeAgo(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  const s = Math.round(ms / 1000);
  const abs = Math.abs(s);
  const suffix = s >= 0 ? "from now" : "ago";
  if (abs < 60) return `${abs} s ${suffix}`;
  if (abs < 3600) return `${Math.round(abs / 60)} min ${suffix}`;
  if (abs < 86400) return `${Math.round(abs / 3600)} h ${suffix}`;
  return `${Math.round(abs / 86400)} d ${suffix}`;
}
