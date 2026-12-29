// Compare decimal values without converting the source digits to a Number.
// PostgreSQL can print trailing zeroes and JS can prefer exponent notation.
function decimalKey(token: string): string {
  const [mantissa, exponent = "0"] = token.split(/[eE]/);
  const negative = token.startsWith("-");
  const [whole, fraction = ""] = mantissa!.slice(negative ? 1 : 0).split(".");
  const digits = whole + fraction;
  let start = 0;
  let end = digits.length;
  while (digits[start] === "0") start++;
  if (start === end) return "0";
  while (digits[end - 1] === "0") end--;
  const power = Number(exponent) - fraction.length + digits.length - end;
  return (negative ? "-" : "") + digits.slice(start, end) + "e" + power;
}

// For locked writes only. SELECT the unwrapped JSONB object as ::text so the
// driver's normal JSON parser cannot round an unknown field before this check.
// Node 24 supplies source text for primitive values in the JSON.parse reviver.
export function parseLockedState(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") throw new Error("Invalid Tracer database state");
  let state: unknown;
  try {
    state = JSON.parse(raw, (_key, value: unknown, context?: { source?: string }) => {
      if (typeof value === "number") {
        const source = context?.source;
        const printed = String(value);
        if (!source || !Number.isFinite(value) ||
            (source !== printed && decimalKey(source) !== decimalKey(printed))) {
          throw new Error("Tracer database number cannot be preserved");
        }
      }
      return value;
    });
  } catch (error) {
    // Native parse errors may include excerpts of customer data.
    if (!(error instanceof SyntaxError)) throw error;
    // Leave state unset and use the same generic shape error below.
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("Invalid Tracer database state");
  }
  return state as Record<string, unknown>;
}
