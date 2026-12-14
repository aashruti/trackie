import { describe, expect, it } from "vitest";
import { parseRupees } from "./rupee-input";

describe("parseRupees", () => {
  it("accepts plain, comma-grouped and ₹-prefixed amounts", () => {
    expect(parseRupees("65000")).toBe(65000);
    expect(parseRupees("65,000")).toBe(65000);
    expect(parseRupees("6,50,000")).toBe(650000);
    expect(parseRupees(" ₹ 65,000.50 ")).toBe(65000.5);
    expect(parseRupees("Rs. 1200")).toBe(1200);
  });
  it("treats blank as 0", () => expect(parseRupees("  ")).toBe(0));
  it("rejects text, negatives and stray characters", () => {
    for (const bad of ["65k", "-500", "abc", "65 000x", "1.234"]) expect(parseRupees(bad)).toBeNull();
  });
});
