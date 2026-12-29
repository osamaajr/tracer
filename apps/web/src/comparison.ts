// Accept Arabic-Indic and Eastern Arabic-Indic digits as well as western ones.
// Use integer hundredths throughout, so a 0.10 + 0.20 offer ties a 0.30 offer.
export function minorUnits(raw: string): number | null {
  const value = raw.trim()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16))
    .replace(/[٫,]/, ".");
  if (!/^(?:\d{1,7}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function compare(a: number, deliveryA: number, b: number, deliveryB: number, limit: number | null) {
  const left = a + deliveryA;
  const right = b + deliveryB;
  const minimum = Math.min(left, right);
  return {
    left, right, minimum,
    winner: left < right ? "A" : right < left ? "B" : "tie",
    gap: Math.abs(left - right),
    room: limit === null ? null : limit - minimum,
  };
}
