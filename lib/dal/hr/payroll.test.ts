import { describe, it, expect, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users, employeeProfiles, payrollRuns, payslips, auditLog } from "@/lib/db/schema";
import type { AttendanceDayType, AttendanceSource } from "@/lib/db/enums";
import {
  computePay,
  runningMonthLop,
  absenceUnits,
  lateLopDays,
  shouldCountLate,
  tallyByPayrollMonth,
  accrualStartMonth,
  SALARY_SPLIT,
  DAYS_IN_MONTH,
  generatePayrollRun,
  finalizePayrollRun,
} from "./payroll";

const M = (o: Record<number, number>) => new Map(Object.entries(o).map(([k, v]) => [Number(k), v]));

/**
 * Ground truth: "Copy of Datagami - Salary June 2026.xlsx" → sheet "June 2026".
 * Formula: perDay = gross/30; earned = perDay × (30 − lopDays);
 * takeHome = earned − insurance − professionalTax − tds + additions.
 */
describe("computePay — reproduces the June 2026 salary sheet", () => {
  const CASES: {
    who: string;
    gross: number;
    lopDays: number;
    insurance?: number;
    professionalTax?: number;
    tds?: number;
    earned: number;
    net: number;
  }[] = [
    { who: "DG008 Shweta (full month)", gross: 75000, lopDays: 0, professionalTax: 200, earned: 75000, net: 74800 },
    { who: "DG009 Suresh (full month)", gross: 85000, lopDays: 0, professionalTax: 200, earned: 85000, net: 84800 },
    { who: "DG019 Kunal (full month)", gross: 50000, lopDays: 0, professionalTax: 200, earned: 50000, net: 49800 },
    { who: "DG015 Joseph (TDS ₹15k, no PT)", gross: 150000, lopDays: 0, tds: 15000, professionalTax: 0, earned: 150000, net: 135000 },
    { who: "DG025 Bini (insurance ₹500)", gross: 30000, lopDays: 0, insurance: 500, professionalTax: 200, earned: 30000, net: 29300 },
    { who: "DG020 Kiran (7 LOP days)", gross: 40000, lopDays: 7, professionalTax: 200, earned: 30666.67, net: 30466.67 },
    { who: "DG028 Mangesh (4.5 LOP + insurance)", gross: 35000, lopDays: 4.5, insurance: 500, professionalTax: 200, earned: 29750, net: 29050 },
    { who: "DG032 Abhishek (half-day LOP + insurance)", gross: 37000, lopDays: 0.5, insurance: 500, professionalTax: 200, earned: 36383.33, net: 35683.33 },
    { who: "Prachi (freelancer, no PT)", gross: 12000, lopDays: 0, professionalTax: 0, earned: 12000, net: 12000 },
    { who: "DG033 Divya (intern, 8 LOP)", gross: 10000, lopDays: 8, professionalTax: 0, earned: 7333.33, net: 7333.33 },
  ];

  for (const c of CASES) {
    it(c.who, () => {
      const p = computePay({ gross: c.gross, lopDays: c.lopDays, insurance: c.insurance, professionalTax: c.professionalTax, tds: c.tds });
      expect(p.earnedGross).toBe(c.earned);
      expect(p.netPay).toBe(c.net);
      expect(p.daysWorked).toBe(DAYS_IN_MONTH - c.lopDays);
    });
  }
});

describe("computePay — invariants", () => {
  it("full-month pay equals gross exactly (no rounding drift)", () => {
    // 85000/30 = 2833.333… — must NOT round the per-day before multiplying
    expect(computePay({ gross: 85000, lopDays: 0 }).earnedGross).toBe(85000);
    expect(computePay({ gross: 100000, lopDays: 0 }).earnedGross).toBe(100000);
  });

  it("splits gross into Basic 40% / HRA 16% / Other 44%", () => {
    const p = computePay({ gross: 50000, lopDays: 0 });
    expect(p.basic).toBe(20000);
    expect(p.hra).toBe(8000);
    expect(p.otherAllowance).toBe(22000);
    expect(p.basic + p.hra + p.otherAllowance).toBe(50000);
    expect(SALARY_SPLIT.basic + SALARY_SPLIT.hra + SALARY_SPLIT.other).toBe(1);
  });

  it("uses HRA = 40% of Basic and makes Other the exact Gross remainder", () => {
    const p = computePay({ gross: 33333, lopDays: 0 });
    expect(p.hra).toBe(Math.round(p.basic * 0.4 * 100) / 100);
    expect(p.basic + p.hra + p.otherAllowance).toBe(33333);
  });

  it("net is floored at 0 (deductions can zero pay but never go negative)", () => {
    expect(computePay({ gross: 10000, lopDays: 0, tds: 999999 }).netPay).toBe(0);
  });

  it("caps LOP at the month length (fully absent → 0 earned)", () => {
    const p = computePay({ gross: 60000, lopDays: 40 });
    expect(p.lopDays).toBe(30);
    expect(p.daysWorked).toBe(0);
    expect(p.earnedGross).toBe(0);
    expect(p.netPay).toBe(0);
  });

  it("half-day LOP docks exactly half a day of pay", () => {
    const full = computePay({ gross: 30000, lopDays: 0 }).earnedGross;
    const half = computePay({ gross: 30000, lopDays: 0.5 }).earnedGross;
    expect(full - half).toBe(500); // 30000/30 × 0.5
  });

  it("additions are added; insurance/PT/TDS are deducted", () => {
    const p = computePay({ gross: 30000, lopDays: 0, additions: 1000, insurance: 500, professionalTax: 200, tds: 300 });
    expect(p.netPay).toBe(30000 + 1000 - 500 - 200 - 300);
  });
});

describe("lateLopDays — 3 free lates/month, then half-day each", () => {
  it("0–3 lates are free", () => {
    expect(lateLopDays(0)).toBe(0);
    expect(lateLopDays(3)).toBe(0);
  });
  it("each late beyond 3 docks half a day", () => {
    expect(lateLopDays(4)).toBe(0.5); // 1 over → 0.5
    expect(lateLopDays(5)).toBe(1); // 2 over → 1.0
    expect(lateLopDays(7)).toBe(2); // 4 over → 2.0
  });
});

describe("shouldCountLate — HR confirmation of scanner exceptions", () => {
  it("ignores untouched scanner flags but counts HR-confirmed and manual flags", () => {
    expect(shouldCountLate("scanner", null)).toBe(false);
    expect(shouldCountLate("scanner", 7)).toBe(true);
    expect(shouldCountLate("manual", 7)).toBe(true);
    expect(shouldCountLate("import", null)).toBe(true);
  });
});

describe("absenceUnits — which days draw the leave balance", () => {
  it("leave/absent draw; worked & paid days don't", () => {
    expect(absenceUnits("absent")).toBe(1);
    expect(absenceUnits("paid-leave")).toBe(1);
    expect(absenceUnits("unpaid-leave")).toBe(1);
    expect(absenceUnits("half-day")).toBe(0.5);
    for (const dt of ["office", "wfh", "official-visit", "comp-off", "holiday", "weekly-off"] as const) expect(absenceUnits(dt)).toBe(0);
  });
});

describe("runningMonthLop — overdraw beyond accumulated leave = LOP", () => {
  const AC = 1.5; // 18/yr

  it("absences within the accumulated balance → 0 LOP", () => {
    // by June: 6×1.5 = 9 accrued; 3 absences fit → paid
    expect(runningMonthLop(M({ 6: 3 }), 1, 6, AC, 0)).toBe(0);
  });

  it("the user's example: 4.5 accumulated, take 6 → 1.5 LOP, balance resets", () => {
    // 3 clean months build 4.5, then month 4 takes 6 (its own 1.5 makes 4.5 available)... use carry to reach 4.5 at the target
    // Month 3: balance after accrual = 4.5 (3×1.5), take 6 → over 1.5.
    expect(runningMonthLop(M({ 3: 6 }), 1, 3, AC, 0)).toBe(1.5);
    // Next month starts fresh at 1.5: an absence of 2 → over 0.5.
    expect(runningMonthLop(M({ 3: 6, 4: 2 }), 1, 4, AC, 0)).toBe(0.5);
  });

  it("no negative carry — a prior overdraw doesn't dock a clean later month", () => {
    // Month 3 overdrew; month 4 has 1 absence but balance reset to 0 then +1.5 → fits
    expect(runningMonthLop(M({ 3: 6, 4: 1 }), 1, 4, AC, 0)).toBe(0);
  });

  it("carry-forward from last year is available", () => {
    // 5 carried + 1.5 (month 1) = 6.5; take 6 in month 1 → 0 LOP
    expect(runningMonthLop(M({ 1: 6 }), 1, 1, AC, 5)).toBe(0);
  });

  it("mid-year joiner accrues only from the join month", () => {
    // joined May (start 5); by June 2×1.5 = 3 accrued; 4 absences → 1 LOP
    expect(runningMonthLop(M({ 6: 4 }), 5, 6, AC, 0)).toBe(1);
    // target before start → not employed → 0
    expect(runningMonthLop(M({ 4: 5 }), 5, 4, AC, 0)).toBe(0);
  });
});

describe("tallyByPayrollMonth — buckets by the 26th → 25th payroll month", () => {
  const row = (date: string, dayType: AttendanceDayType, extra: Partial<{ isLate: boolean; source: AttendanceSource; overriddenByUserId: number | null }> = {}) => ({
    employeeId: 1,
    date,
    dayType,
    isLate: false,
    source: "manual" as AttendanceSource,
    overriddenByUserId: null,
    ...extra,
  });

  it("the 25th counts in its own month; the 26th in the next", () => {
    const { absByEmpMonth } = tallyByPayrollMonth(
      [row("2026-11-25", "absent"), row("2026-11-26", "absent"), row("2026-12-25", "paid-leave")],
      2026,
      12,
    );
    expect(absByEmpMonth.get(1)?.get(11)).toBe(1); // 25 Nov → November
    expect(absByEmpMonth.get(1)?.get(12)).toBe(2); // 26 Nov + 25 Dec → December
  });

  it("present / paid-leave / late tallies cover only the target payroll month", () => {
    const { monthStats } = tallyByPayrollMonth(
      [
        row("2026-11-25", "office", { isLate: true }), // November — excluded
        row("2026-11-26", "office", { isLate: true }),
        row("2026-12-01", "half-day"),
        row("2026-12-10", "paid-leave"),
        row("2026-12-20", "wfh", { isLate: true, source: "scanner" }), // unreviewed scanner late — not counted
        row("2026-12-26", "office"), // January 2027 — excluded
      ],
      2026,
      12,
    );
    expect(monthStats.get(1)).toEqual({ present: 2.5, paidLeave: 1, late: 1 });
  });

  it("26–31 December belongs to next year's January, not this year's December", () => {
    const rows = [row("2026-12-28", "absent")];
    expect(tallyByPayrollMonth(rows, 2026, 12).absByEmpMonth.get(1)?.get(12)).toBeUndefined();
    expect(tallyByPayrollMonth(rows, 2027, 1).absByEmpMonth.get(1)?.get(1)).toBe(1);
  });

  it("scanner rows never draw on the leave balance", () => {
    const { absByEmpMonth } = tallyByPayrollMonth([row("2026-12-02", "absent", { source: "scanner" })], 2026, 12);
    expect(absByEmpMonth.get(1)?.get(12)).toBeUndefined();
  });
});

describe("accrualStartMonth — date of joining in payroll months", () => {
  it("joined before the payroll year → accrues from January", () => {
    expect(accrualStartMonth("2024-03-10", 2026)).toBe(1);
    expect(accrualStartMonth(null, 2026)).toBe(1);
  });
  it("joined on the 26th → accrues from the next payroll month", () => {
    expect(accrualStartMonth("2026-05-25", 2026)).toBe(5);
    expect(accrualStartMonth("2026-05-26", 2026)).toBe(6);
  });
  it("joined 26–31 Dec → starts in next year's January cycle", () => {
    expect(accrualStartMonth("2026-12-27", 2026)).toBe(13); // not in 2026's payroll year at all
    expect(accrualStartMonth("2026-12-27", 2027)).toBe(1);
  });
  it("joined in a later year → never accrues this year", () => {
    expect(accrualStartMonth("2027-03-01", 2026)).toBe(13);
  });
});

describe("generatePayrollRun / finalizePayrollRun — actor stamping (Task B13)", () => {
  const RUN = String(Date.now()).slice(-7);
  const YEAR = 2099; // far-future cycle — never collides with a real payroll run
  const MONTH = 1;
  const ACTOR_A = { id: 1, roles: ["super-admin" as const] };
  const ACTOR_B = { id: 3, roles: ["super-admin" as const] };

  let userId: number;
  let runId: number;
  let firstSlipIds: number[] = [];

  it("creating a draft run stamps payroll_runs + payslips with the actor", async () => {
    const [u] = await db
      .insert(users)
      .values({ name: `Payroll Audit Test ${RUN}`, email: `payroll-audit-${RUN}@test.local`, passwordHash: "x", role: "viewer" })
      .returning({ id: users.id });
    userId = u.id;
    await db.insert(employeeProfiles).values({ userId, employeeCode: `PRT${RUN}`, status: "active", monthlySalary: "1000", createdBy: ACTOR_A.id, updatedBy: ACTOR_A.id });

    const res = await generatePayrollRun(ACTOR_A, YEAR, MONTH);
    runId = res.runId;
    expect(res.employees).toBeGreaterThan(0);

    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
    expect(run.createdBy).toBe(ACTOR_A.id);
    expect(run.updatedBy).toBe(ACTOR_A.id);

    const slips = await db.select().from(payslips).where(eq(payslips.runId, runId));
    expect(slips.length).toBe(res.employees);
    for (const s of slips) {
      expect(s.createdBy).toBe(ACTOR_A.id);
      expect(s.updatedBy).toBe(ACTOR_A.id);
    }
    firstSlipIds = slips.map((s) => s.id);
  });

  it("regenerating an existing draft re-stamps payroll_runs.updated_by and the new payslips with the new actor, and the DELETE audit rows for the replaced payslips carry the actor", async () => {
    const res = await generatePayrollRun(ACTOR_B, YEAR, MONTH);
    expect(res.runId).toBe(runId);

    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
    expect(run.updatedBy).toBe(ACTOR_B.id); // updated_by moves to the regenerating actor
    expect(run.createdBy).toBe(ACTOR_A.id); // created_by never changes on update

    const newSlips = await db.select().from(payslips).where(eq(payslips.runId, runId));
    for (const s of newSlips) {
      expect(s.createdBy).toBe(ACTOR_B.id);
      expect(s.updatedBy).toBe(ACTOR_B.id);
    }

    // The old payslip rows were deleted via stampedDeleteWhere — their DELETE
    // audit rows must show the regenerating actor (B), not the original creator (A).
    for (const id of firstSlipIds) {
      const rows = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.tableName, "payslips"), eq(auditLog.rowId, String(id)), eq(auditLog.op, "DELETE")));
      expect(rows.length).toBe(1);
      expect(rows[0].actorId).toBe(ACTOR_B.id);
    }
  });

  it("finalizing a draft stamps payroll_runs.updated_by with the finalizing actor", async () => {
    await finalizePayrollRun(ACTOR_A, runId);
    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId));
    expect(run.status).toBe("finalized");
    expect(run.updatedBy).toBe(ACTOR_A.id);
  });

  afterAll(async () => {
    if (runId) {
      const finalSlips = await db.select({ id: payslips.id }).from(payslips).where(eq(payslips.runId, runId));
      await db.delete(payslips).where(eq(payslips.runId, runId));
      for (const s of finalSlips) {
        await db.delete(auditLog).where(and(eq(auditLog.tableName, "payslips"), eq(auditLog.rowId, String(s.id))));
      }
      await db.delete(auditLog).where(and(eq(auditLog.tableName, "payroll_runs"), eq(auditLog.rowId, String(runId))));
      for (const id of firstSlipIds) {
        await db.delete(auditLog).where(and(eq(auditLog.tableName, "payslips"), eq(auditLog.rowId, String(id))));
      }
      await db.delete(payrollRuns).where(eq(payrollRuns.id, runId));
    }
    if (userId) {
      await db.delete(employeeProfiles).where(eq(employeeProfiles.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });
});
