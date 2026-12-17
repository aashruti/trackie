import { describe, it, expect } from "vitest";
import { carryForwardFrom, LEAVE_CARRY_FORWARD_CAP } from "./leave-policy";

describe("carryForwardFrom — up to 5 days carry, the rest lapses", () => {
  it("carries the whole balance when it is under the cap", () => {
    expect(carryForwardFrom(3)).toBe(3);
    expect(carryForwardFrom(4.5)).toBe(4.5);
  });
  it("caps at 5", () => {
    expect(LEAVE_CARRY_FORWARD_CAP).toBe(5);
    expect(carryForwardFrom(5)).toBe(5);
    expect(carryForwardFrom(11)).toBe(5);
  });
  it("never carries a negative (overdrawn) balance", () => {
    expect(carryForwardFrom(-7)).toBe(0);
    expect(carryForwardFrom(0)).toBe(0);
  });
  it("rounds away float noise from 1/12 accruals", () => {
    expect(carryForwardFrom(18 / 12 * 2 - 1.0000000001)).toBe(2);
  });
});
