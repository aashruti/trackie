import { describe, expect, it } from "vitest";
import {
  attendanceBalanceEffect,
  classifyScannerDay,
  normalizeCompanyDayType,
} from "./attendance";

describe("normalizeCompanyDayType — Saturday policy", () => {
  it("counts company-wide Saturday WFH rows as Present", () => {
    expect(normalizeCompanyDayType("2026-07-04", "wfh")).toBe("office");
    expect(normalizeCompanyDayType("2026-07-11", "wfh")).toBe("office");
  });

  it("keeps optional WFH on other weekdays distinct", () => {
    expect(normalizeCompanyDayType("2026-07-03", "wfh")).toBe("wfh");
    expect(normalizeCompanyDayType("2026-07-06", "wfh")).toBe("wfh");
  });
});

describe("attendanceBalanceEffect — manual marks update leave ledger", () => {
  it("draws paid leave and half-days from Used", () => {
    expect(attendanceBalanceEffect("paid-leave")).toEqual({ used: 1, unpaid: 0 });
    expect(attendanceBalanceEffect("paid-leave", 0, true)).toEqual({ used: 0.5, unpaid: 0 });
    expect(attendanceBalanceEffect("half-day")).toEqual({ used: 0.5, unpaid: 0 });
  });

  it("tracks unpaid leave and absences in Unpaid", () => {
    expect(attendanceBalanceEffect("unpaid-leave")).toEqual({ used: 0, unpaid: 1 });
    expect(attendanceBalanceEffect("absent")).toEqual({ used: 0, unpaid: 1 });
    expect(attendanceBalanceEffect("unpaid-leave", 0.5)).toEqual({ used: 0, unpaid: 0.5 });
  });

  it("does not change leave balances for worked or paid company days", () => {
    for (const dayType of ["office", "wfh", "official-visit", "comp-off", "weekly-off", "holiday"] as const) {
      expect(attendanceBalanceEffect(dayType)).toEqual({ used: 0, unpaid: 0 });
    }
  });
});

describe("classifyScannerDay — company policy on top of the device status", () => {
  const day = (date: string, status: string, extra: Partial<{ inTime: string | null; outTime: string | null; annotation: string | null }> = {}) => ({
    code: "1", name: "x", date, status, inTime: null, outTime: null, totalMinutes: 0, annotation: null, ...extra,
  });
  it("a plain 'A' on a company holiday is a holiday, not an absence", () => {
    expect(classifyScannerDay(day("2026-11-10", "A"), true)).toEqual({ dayType: "holiday", lop: 0 });
  });
  it("a plain 'A' on a Saturday is the company WFH Saturday (Present)", () => {
    expect(classifyScannerDay(day("2026-11-07", "A"), false)).toEqual({ dayType: "office", lop: 0 });
  });
  it("a weekday 'A' stays absent; notes still win", () => {
    expect(classifyScannerDay(day("2026-11-06", "A"), false)).toEqual({ dayType: "absent", lop: 1 });
    expect(classifyScannerDay(day("2026-11-07", "A", { annotation: "Leave" }), false).dayType).toBe("paid-leave");
    expect(classifyScannerDay(day("2026-11-06", "A", { annotation: "WFH" }), false).dayType).toBe("wfh");
  });
});
