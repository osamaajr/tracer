import type { Money } from "./types";

export function money(amountMinor: number, currency: string): Money {
  const normalizedCurrency = currency.trim().toUpperCase();

  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
    throw new Error("Currency must be an ISO 4217-style 3-letter code");
  }

  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new Error("Money amount must be a non-negative integer minor-unit value");
  }

  return { amountMinor, currency: normalizedCurrency };
}

export function gbp(amountMinor: number): Money {
  return money(amountMinor, "GBP");
}

export function parseGbpPrice(value: string | number | null | undefined): Money | null {
  return parsePrice(value, "GBP");
}

export function parsePrice(
  value: string | number | null | undefined,
  fallbackCurrency = "GBP",
): Money | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }

    // Shift the decimal point before rounding (1.005 * 100 loses half a penny).
    const [digits, exponent] = value.toString().split("e");
    const minor = Math.round(Number(String(digits) + "e" + (Number(exponent ?? 0) + 2)));
    return Number.isSafeInteger(minor) ? money(minor, fallbackCurrency) : null;
  }

  if (!value) {
    return null;
  }

  const normalised = value
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (/(?:^|\s)-\s*(?:£|\$|€|GBP|USD|EUR|\d)/i.test(normalised)) {
    return null;
  }

  const decoratedMatch = normalised.match(
    /(?:£|\$|€|GBP|USD|EUR)\s*([0-9][0-9.,\s]*)|([0-9][0-9.,\s]*)\s*(?:£|\$|€|GBP|USD|EUR)/i,
  );
  const bareMatch = normalised.match(/^([0-9][0-9.,\s]*)$/);
  const rawNumber = (decoratedMatch?.[1] ?? decoratedMatch?.[2] ?? bareMatch?.[1])?.trim();

  if (!rawNumber) {
    return null;
  }
  const minor = parseLocalizedMinor(rawNumber);
  return minor === null ? null : money(minor, inferCurrency(normalised, fallbackCurrency));
}

function parseLocalizedMinor(raw: string): number | null {
  // A single trailing one- or two-digit group is fractional. Any remaining
  // separators must group thousands consistently, never join separate prices.
  const decimal = /([.,])(\d{1,2})$/.exec(raw);
  const whole = decimal ? raw.slice(0, decimal.index) : raw;
  if (!/^\d+$/.test(whole)) {
    const groups = /^\d{1,3}([., ])\d{3}(?:\1\d{3})*$/.exec(whole);
    if (!groups || groups[1] === decimal?.[1]) return null;
  }
  const digits = whole.replace(/[., ]/g, "");
  const minor = Number(digits + (decimal?.[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function subtractMoney(left: Money, right: Money): Money {
  assertSameCurrency(left, right);

  return money(left.amountMinor - right.amountMinor, left.currency);
}

export function isLessThan(left: Money, right: Money): boolean {
  assertSameCurrency(left, right);

  return left.amountMinor < right.amountMinor;
}

// Keep repeated list rendering cheap without retaining unbounded currency inputs.
const moneyFormatters = new Map<string, Intl.NumberFormat>();
const maximumMoneyFormatters = 32;

export function formatMoney(value: Money): string {
  const pounds = value.amountMinor / 100;

  const maximumFractionDigits = Number.isInteger(pounds) ? 0 : 2;
  const key = `${value.currency}:${maximumFractionDigits}`;
  let formatter = moneyFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: value.currency,
      maximumFractionDigits,
    });
    if (moneyFormatters.size >= maximumMoneyFormatters) {
      const oldestKey = moneyFormatters.keys().next().value;
      if (oldestKey !== undefined) moneyFormatters.delete(oldestKey);
    }
    moneyFormatters.set(key, formatter);
  }
  return formatter.format(pounds);
}

function inferCurrency(value: string, fallbackCurrency: string): string {
  if (value.includes("£") || /\bGBP\b/i.test(value)) {
    return "GBP";
  }

  if (value.includes("$") || /\bUSD\b/i.test(value)) {
    return "USD";
  }

  if (value.includes("€") || /\bEUR\b/i.test(value)) {
    return "EUR";
  }

  return fallbackCurrency;
}

function assertSameCurrency(left: Money, right: Money): void {
  if (left.currency !== right.currency) {
    throw new Error(`Currency mismatch: ${left.currency} and ${right.currency}`);
  }
}
