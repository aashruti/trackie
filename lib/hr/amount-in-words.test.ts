import { describe, expect, it } from "vitest";
import { rupeesInWords } from "./amount-in-words";

describe("rupeesInWords — Indian numbering", () => {
  it("writes a typical net pay", () => {
    expect(rupeesInWords(55300)).toBe("Rupees Fifty-Five Thousand Three Hundred Only");
  });

  it("uses crore and lakh, not million", () => {
    expect(rupeesInWords(10500000)).toBe("Rupees One Crore Five Lakh Only");
    expect(rupeesInWords(123456789)).toBe(
      "Rupees Twelve Crore Thirty-Four Lakh Fifty-Six Thousand Seven Hundred Eighty-Nine Only",
    );
    expect(rupeesInWords(100000)).toBe("Rupees One Lakh Only");
  });

  it("counts crores past ninety-nine", () => {
    expect(rupeesInWords(1_250_000_000)).toBe("Rupees One Hundred Twenty-Five Crore Only");
  });

  it("handles zero, teens and round tens", () => {
    expect(rupeesInWords(0)).toBe("Rupees Zero Only");
    expect(rupeesInWords(13)).toBe("Rupees Thirteen Only");
    expect(rupeesInWords(40)).toBe("Rupees Forty Only");
    expect(rupeesInWords(1001)).toBe("Rupees One Thousand One Only");
  });

  it("adds paise only when non-zero", () => {
    expect(rupeesInWords(55300.5)).toBe("Rupees Fifty-Five Thousand Three Hundred and Fifty Paise Only");
    expect(rupeesInWords(1234.07)).toBe("Rupees One Thousand Two Hundred Thirty-Four and Seven Paise Only");
    expect(rupeesInWords(0.75)).toBe("Rupees Zero and Seventy-Five Paise Only");
    expect(rupeesInWords(200.0)).toBe("Rupees Two Hundred Only");
  });

  it("rounds to the nearest paisa, carrying into rupees", () => {
    expect(rupeesInWords(99.999)).toBe("Rupees One Hundred Only");
    expect(rupeesInWords(10.005)).toBe("Rupees Ten and One Paise Only");
  });

  it("refuses negative or non-finite amounts", () => {
    expect(() => rupeesInWords(-1)).toThrow(RangeError);
    expect(() => rupeesInWords(Number.NaN)).toThrow(RangeError);
    expect(() => rupeesInWords(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
