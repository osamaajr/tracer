import { expect, it } from "vitest";
import { parseLockedState } from "../repositories/parseLockedState";

it("retains unknown nested keys and literal identifiers when another field changes", () => {
  const text = '{"products":[],"future":{"id":"90071992547409931234567890","__proto__":{"x":2},"array":[4.55,true,null]}}';
  const parsed = parseLockedState(text);
  parsed.products = [{ id: "new" }];
  expect(JSON.parse(JSON.stringify(parsed)).future).toStrictEqual(JSON.parse(text).future);
  expect(Object.hasOwn(parsed.future as object, "__proto__")).toBe(true);
});

it.each([
  ["0.0000", "0"], ["-0.00000", "0"], ["-1.2500", "-1.25"], ["145.0", "145"],
  ["0.00000001230000", "1.23e-8"], ["1000000000000000000000", "1e+21"],
  ["1.230E+3", "1230"], ["9007199254740991", "9007199254740991"],
])("accepts equivalent decimal notation %s", (raw, printed) => {
  expect(JSON.stringify(parseLockedState('{"value":' + raw + '}'))).toBe('{"value":' + printed + '}');
});

it.each([
  "9007199254740993", "-90071992547409931234567890", "1000000000000000128",
  "0.123456789012345678901", "1.0000000000000001", "1e-400", "1e309",
  "0." + "0".repeat(800) + "1", "1" + "0".repeat(500),
])("rejects lossy numbers even inside unrecognized fields", (raw) => {
  expect(() => parseLockedState('{"extra":{"deep":[5,{"value":' + raw + '}]}}'))
    .toThrow("Tracer database number cannot be preserved");
});

it.each([undefined, {}, "[]", "null", '"legacy wrapper"', '{"private-key": private-value}'])(
  "requires unparsed object text and never includes raw data in parse errors",
  raw => {
    expect(() => parseLockedState(raw)).toThrow(/^Invalid Tracer database state$/);
  },
);
