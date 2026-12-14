import { describe, expect, it } from "vitest";
import {
  PAYROLL_CYCLE_START_DAY,
  payrollCycle,
  payrollMonthOf,
  currentPayrollMonth,
  shiftPayrollMonth,
  formatCycleRange,
  parsePayrollMonthParam,
  cycleDayLabel,
} from "./payroll-cycle";

describe("payrollCycle — 26th → 25th, named by the month it ends in", () => {
  it("starts on the 26th", () => expect(PAYROLL_CYCLE_START_DAY).toBe(26));

  it("December 2026 = 26 Nov → 25 Dec (30 days)", () => {
    const c = payrollCycle(2026, 12);
    expect(c.start).toBe("2026-11-26");
    expect(c.end).toBe("2026-12-25");
    expect(c.dates).toHaveLength(30);
    expect(c.dates[0]).toBe("2026-11-26");
    expect(c.dates.at(-1)).toBe("2026-12-25");
  });

  it("January wraps back into the previous December", () => {
    const c = payrollCycle(2027, 1);
    expect(c.start).toBe("2026-12-26");
    expect(c.end).toBe("2027-01-25");
    expect(c.dates).toHaveLength(31);
  });

  it("March covers February's tail in leap and non-leap years", () => {
    expect(payrollCycle(2027, 3).dates).toHaveLength(28); // 26 Feb–25 Mar 2027 (Feb has 28)
    expect(payrollCycle(2028, 3).dates).toHaveLength(29); // 2028 is a leap year
  });

  it("consecutive cycles tile the calendar with no gap or overlap", () => {
    for (let m = 1; m <= 12; m++) {
      const a = payrollCycle(2026, m);
      const [ny, nm] = m === 12 ? [2027, 1] : [2026, m + 1];
      const b = payrollCycle(ny, nm);
      const next = new Date(Date.parse(a.end + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
      expect(b.start).toBe(next);
    }
  });
});

describe("payrollMonthOf — which cycle a date belongs to", () => {
  it("the 25th closes the cycle; the 26th opens the next", () => {
    expect(payrollMonthOf("2026-12-25")).toEqual({ year: 2026, month: 12 });
    expect(payrollMonthOf("2026-12-26")).toEqual({ year: 2027, month: 1 });
    expect(payrollMonthOf("2026-11-26")).toEqual({ year: 2026, month: 12 });
    expect(payrollMonthOf("2026-12-01")).toEqual({ year: 2026, month: 12 });
  });

  it("every date of a cycle maps back to that cycle", () => {
    for (const [y, m] of [[2026, 1], [2026, 3], [2026, 12], [2028, 3]] as const) {
      for (const d of payrollCycle(y, m).dates) expect(payrollMonthOf(d)).toEqual({ year: y, month: m });
    }
  });
});

describe("currentPayrollMonth — uses the IST calendar date", () => {
  it("12 Dec → December", () => {
    expect(currentPayrollMonth(new Date("2026-12-12T06:00:00Z"))).toEqual({ year: 2026, month: 12 });
  });
  it("late on 25 Dec UTC is already 26 Dec in India → January", () => {
    expect(currentPayrollMonth(new Date("2026-12-25T20:00:00Z"))).toEqual({ year: 2027, month: 1 });
  });
  it("early 26 Dec UTC (still 26 Dec IST) → January", () => {
    expect(currentPayrollMonth(new Date("2026-12-26T01:00:00Z"))).toEqual({ year: 2027, month: 1 });
  });
});

describe("shiftPayrollMonth / parsePayrollMonthParam / formatCycleRange", () => {
  it("steps across year ends", () => {
    expect(shiftPayrollMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftPayrollMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 });
  });
  it("parses ?month=YYYY-MM and falls back otherwise", () => {
    const fb = { year: 2026, month: 12 };
    expect(parsePayrollMonthParam("2026-06", fb)).toEqual({ year: 2026, month: 6 });
    expect(parsePayrollMonthParam("2026-13", fb)).toEqual(fb);
    expect(parsePayrollMonthParam(undefined, fb)).toEqual(fb);
  });
  it("formats the range for display", () => {
    expect(formatCycleRange(2026, 12)).toBe("26 Nov – 25 Dec 2026");
    expect(formatCycleRange(2027, 1)).toBe("26 Dec 2026 – 25 Jan 2027");
  });
});

describe("cycleDayLabel", () => {
  it("names the month on the first column and on the 1st", () => {
    const labels = payrollCycle(2026, 12).dates.map(cycleDayLabel);
    expect(labels[0]).toBe("26 Nov");
    expect(labels[1]).toBe("27");
    expect(labels[5]).toBe("1 Dec");
    expect(labels.at(-1)).toBe("25");
  });
});
