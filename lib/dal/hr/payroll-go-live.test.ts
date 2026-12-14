import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray, and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users, employeeProfiles, attendanceRecords } from "@/lib/db/schema";
import {
  runningMonthLeave,
  employmentInCycle,
  payrollEligibility,
  tallyByPayrollMonth,
  previewPayroll,
  acceptScannerDays,
} from "./payroll";
import { writeScannerDays, type ScannerDay } from "./attendance";
import { isIsoDate, validateEmployeeInput } from "./employees";
import { payrollCycle } from "@/lib/hr/payroll-cycle";

const M = (o: Record<number, number>) => new Map(Object.entries(o).map(([k, v]) => [Number(k), v]));
const DEC_2026 = payrollCycle(2026, 12).dates; // 26 Nov – 25 Dec, 30 days

describe("runningMonthLeave — opening / closing balance", () => {
  it("reports what was brought in, accrued, used and carried out", () => {
    // 1.5/mo from Jan; Nov had 2 absences → by Dec 1 the balance is 16.5 − 2 = 14.5
    const r = runningMonthLeave(M({ 11: 2, 12: 3 }), 1, 12, 1.5, 0);
    expect(r.leave).toEqual({ opening: 14.5, accrued: 1.5, absences: 3, closing: 13 });
    expect(r.lop).toBe(0);
  });
  it("overdraw is LOP and the month closes at 0", () => {
    const r = runningMonthLeave(M({ 2: 5 }), 1, 2, 1.5, 0);
    expect(r.lop).toBe(2);
    expect(r.leave).toEqual({ opening: 1.5, accrued: 1.5, absences: 5, closing: 0 });
  });
  it("carry-forward shows up as the January opening", () => {
    expect(runningMonthLeave(new Map(), 1, 1, 1.5, 4).leave.opening).toBe(4);
  });
});

describe("employmentInCycle / payrollEligibility — joiners and leavers", () => {
  it("counts days from joining through leaving, inclusive", () => {
    expect(employmentInCycle(null, null, DEC_2026)).toEqual({ employedDays: 30, notEmployedDays: 0 });
    expect(employmentInCycle("2026-12-11", null, DEC_2026)).toEqual({ employedDays: 15, notEmployedDays: 15 });
    expect(employmentInCycle("2025-04-01", "2026-12-05", DEC_2026)).toEqual({ employedDays: 10, notEmployedDays: 20 });
    expect(employmentInCycle("2026-11-26", null, DEC_2026).notEmployedDays).toBe(0);
  });
  it("pays the days employed on the 30-day basis, whatever the month's length", () => {
    const NOV_2026 = payrollCycle(2026, 11).dates; // 26 Oct – 25 Nov, 31 days
    const MAR_2027 = payrollCycle(2027, 3).dates; // 26 Feb – 25 Mar 2027, 28 days
    expect(NOV_2026).toHaveLength(31);
    expect(MAR_2027).toHaveLength(28);
    // Joined 11 Nov: on the rolls 15 days → paid 15, so 15 LOP (not 31 − 15 = 16).
    expect(employmentInCycle("2026-11-11", null, NOV_2026)).toEqual({ employedDays: 15, notEmployedDays: 15 });
    // Left 10 Mar 2027: on the rolls 13 days → paid 13, so 17 LOP (not 28 − 13 = 15).
    expect(employmentInCycle(null, "2027-03-10", MAR_2027)).toEqual({ employedDays: 13, notEmployedDays: 17 });
    // A full month is never docked, long or short.
    expect(employmentInCycle(null, null, NOV_2026).notEmployedDays).toBe(0);
    expect(employmentInCycle(null, null, MAR_2027).notEmployedDays).toBe(0);
    // On the rolls 30 of 31 days → a full 30 days' pay.
    expect(employmentInCycle("2026-10-27", null, NOV_2026).notEmployedDays).toBe(0);
  });
  const base = { status: "active" as const, doj: null, dol: null, gross: 30000 };
  it("joins after the month / left before it → not on payroll, silently", () => {
    expect(payrollEligibility({ ...base, doj: "2026-12-26" }, DEC_2026)).toEqual({ include: false, reason: null });
    expect(payrollEligibility({ ...base, status: "inactive", dol: "2026-11-25" }, DEC_2026)).toEqual({ include: false, reason: null });
  });
  it("a deactivated leaver with a leaving date in the month is paid for their days", () => {
    expect(payrollEligibility({ ...base, status: "inactive", dol: "2026-12-05" }, DEC_2026)).toEqual({ include: true, employedDays: 10, notEmployedDays: 20 });
  });
  it("deactivated without a leaving date stays off payroll", () => {
    expect(payrollEligibility({ ...base, status: "inactive" }, DEC_2026)).toEqual({ include: false, reason: null });
  });
  it("no gross salary → off payroll, and HR is told why", () => {
    expect(payrollEligibility({ ...base, gross: 0 }, DEC_2026)).toEqual({ include: false, reason: "No gross salary set" });
  });
});

describe("tallyByPayrollMonth — scanner rows count once reviewed", () => {
  const row = (overriddenByUserId: number | null) => ({
    employeeId: 1, date: "2026-12-02", dayType: "absent" as const, isLate: true, source: "scanner" as const, overriddenByUserId,
  });
  it("raw scanner absence and late are ignored; reviewed ones count", () => {
    expect(tallyByPayrollMonth([row(null)], 2026, 12).absByEmpMonth.get(1)?.get(12)).toBeUndefined();
    const reviewed = tallyByPayrollMonth([row(7)], 2026, 12);
    expect(reviewed.absByEmpMonth.get(1)?.get(12)).toBe(1);
    expect(reviewed.monthStats.get(1)?.late).toBe(1);
  });
});

describe("employee input validation", () => {
  it("isIsoDate rejects impossible dates", () => {
    expect(isIsoDate("2026-12-14")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("14/12/2026")).toBe(false);
  });
  it("leaving before joining, negative or non-numeric salary are refused", () => {
    expect(() => validateEmployeeInput({ employeeCode: "X1", dateOfJoining: "2026-12-10", dateOfLeaving: "2026-12-01" })).toThrow(/before the date of joining/);
    expect(() => validateEmployeeInput({ employeeCode: "X1", monthlySalary: -1 })).toThrow(/monthly salary/);
    expect(() => validateEmployeeInput({ employeeCode: "X1", monthlySalary: Number.NaN })).toThrow(/monthly salary/);
    expect(() => validateEmployeeInput({ employeeCode: "X1", dateOfLeaving: "2026-13-01" })).toThrow(/date of leaving/);
  });
});

// ---- Against the local DB, in a far-future payroll month (Dec 2099 = 26 Nov – 25 Dec 2099).
describe("previewPayroll / acceptScannerDays / writeScannerDays — December 2099", () => {
  const RUN = String(Date.now()).slice(-7);
  const HR = { id: 1, roles: ["super-admin" as const] };
  const Y = 2099;
  const MON = 12;
  const ids: Record<string, number> = {};
  const userIds: number[] = [];

  async function mk(key: string, profile: Partial<typeof employeeProfiles.$inferInsert>) {
    const [u] = await db.insert(users).values({ name: `GoLive ${key} ${RUN}`, email: `golive-${key.toLowerCase()}-${RUN}@test.local`, passwordHash: "x", role: "viewer" }).returning({ id: users.id });
    userIds.push(u.id);
    const [e] = await db
      .insert(employeeProfiles)
      .values({ userId: u.id, employeeCode: `GL${key}${RUN}`, status: "active", monthlySalary: "30000", dateOfJoining: "2099-01-01", ...profile })
      .returning({ id: employeeProfiles.id });
    ids[key] = e.id;
  }

  beforeAll(async () => {
    await mk("J", { dateOfJoining: "2099-12-11" }); // joiner: 15 of 30 days
    await mk("L", { status: "inactive", dateOfLeaving: "2099-12-05" }); // leaver: 10 of 30 days
    await mk("Z", { monthlySalary: "0" }); // self-service profile, no salary
    await mk("X", { status: "inactive" }); // deactivated, no leaving date
    await mk("D", {}); // regular, scanner days
    await db.insert(attendanceRecords).values([
      { employeeId: ids.D, date: "2099-12-02", dayType: "absent", source: "scanner", lopDays: "1" },
      { employeeId: ids.D, date: "2099-12-03", dayType: "absent", source: "manual", lopDays: "1", overriddenByUserId: HR.id },
      // HR marked the joiner absent before they joined — must not draw on leave.
      { employeeId: ids.J, date: "2099-12-01", dayType: "absent", source: "manual", lopDays: "1" },
    ]);
  });

  afterAll(async () => {
    const all = Object.values(ids);
    if (all.length) {
      await db.delete(attendanceRecords).where(inArray(attendanceRecords.employeeId, all));
      await db.delete(employeeProfiles).where(inArray(employeeProfiles.id, all));
    }
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  });

  const line = (p: Awaited<ReturnType<typeof previewPayroll>>, key: string) => p.lines.find((l) => l.employeeId === ids[key]);

  it("pays joiners and leavers only for the days they were employed", async () => {
    const p = await previewPayroll(HR, Y, MON);
    const j = line(p, "J")!;
    expect(j.breakdown?.lop.fromNotEmployed).toBe(15);
    expect(j.lopDays).toBe(15);
    expect(j.earnedGross).toBe(15000);
    expect(j.breakdown?.lop.fromDays).toBe(0); // the pre-joining "absent" is ignored
    const l = line(p, "L")!;
    expect(l.lopDays).toBe(20);
    expect(l.earnedGross).toBe(10000);
  });

  it("leaves ₹0-salary profiles off payroll but lists them; drops deactivated-without-date silently", async () => {
    const p = await previewPayroll(HR, Y, MON);
    expect(line(p, "Z")).toBeUndefined();
    expect(p.excluded.find((x) => x.employeeId === ids.Z)?.reason).toBe("No gross salary set");
    expect(line(p, "X")).toBeUndefined();
    expect(p.excluded.find((x) => x.employeeId === ids.X)).toBeUndefined();
  });

  it("flags unreviewed scanner absences; accepting them makes them count", async () => {
    const before = await previewPayroll(HR, Y, MON);
    expect(before.unreviewedScanner.find((u) => u.employeeId === ids.D)).toMatchObject({ absenceDays: 1, lates: 0 });
    const d0 = line(before, "D")!.breakdown!.leave!;
    expect(d0.absences).toBe(1); // only HR's manual absence on the 3rd

    const { accepted } = await acceptScannerDays(HR, Y, MON);
    expect(accepted).toBeGreaterThanOrEqual(1);

    const after = await previewPayroll(HR, Y, MON);
    expect(after.unreviewedScanner.find((u) => u.employeeId === ids.D)).toBeUndefined();
    const d1 = line(after, "D")!.breakdown!.leave!;
    expect(d1.absences).toBe(2);
    expect(d1.closing).toBe(Math.round((d1.opening + d1.accrued - 2) * 100) / 100);
  });

  it("a scanner re-upload never overwrites HR's marks or reviewed scanner days", async () => {
    const day = (date: string): ScannerDay => ({
      employeeId: ids.D, date, dayType: "office", isLate: false, lateMinutes: 0, isEarlyLeave: false, earlyMinutes: 0,
      firstIn: "10:00", lastOut: "19:00", workedMinutes: 540, lopDays: 0,
    });
    // 2nd = accepted scanner absence, 3rd = HR manual absence, 4th = new day.
    const res = await writeScannerDays(HR, null, [day("2099-12-02"), day("2099-12-03"), day("2099-12-04")]);
    expect(res).toEqual({ committed: 1, kept: 2 });
    const rows = await db
      .select({ date: attendanceRecords.date, dayType: attendanceRecords.dayType, source: attendanceRecords.source })
      .from(attendanceRecords)
      .where(and(eq(attendanceRecords.employeeId, ids.D), inArray(attendanceRecords.date, ["2099-12-02", "2099-12-03", "2099-12-04"])))
      .orderBy(attendanceRecords.date);
    expect(rows).toEqual([
      { date: "2099-12-02", dayType: "absent", source: "scanner" },
      { date: "2099-12-03", dayType: "absent", source: "manual" },
      { date: "2099-12-04", dayType: "office", source: "scanner" },
    ]);
    // An auto-applied company holiday is kept as well.
    await db.insert(attendanceRecords).values({ employeeId: ids.D, date: "2099-12-07", dayType: "holiday", source: "auto-off", lopDays: "0" });
    expect(await writeScannerDays(HR, null, [{ ...day("2099-12-07"), dayType: "absent", lopDays: 1 }])).toEqual({ committed: 0, kept: 1 });
    // …but a raw, unreviewed scanner day is refreshed by a newer upload.
    const again = await writeScannerDays(HR, null, [{ ...day("2099-12-04"), dayType: "half-day", lopDays: 0.5 }]);
    expect(again).toEqual({ committed: 1, kept: 0 });
  });
});
