import "server-only";

import { and, asc, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { attendanceRecords, employeeProfiles, leaveBalances, leaveTypes, payrollRuns, payslips, users } from "@/lib/db/schema";
import { assertHrAccess, type SessionUser } from "@/lib/dal/authz";
import { stampedDeleteWhere } from "@/lib/dal/audit";
import { UserError } from "@/lib/dal/errors";
import { getEmployeeForUser } from "./leave";
import type { AttendanceDayType, AttendanceSource } from "@/lib/db/enums";
import { payrollCycle, payrollMonthOf } from "@/lib/hr/payroll-cycle";

// Day types that count toward "present/worked" (half-day counts as 0.5).
const PRESENT_TYPES: AttendanceDayType[] = ["office", "wfh", "official-visit", "comp-off"];

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---- Pure pay computation (calibrated to the Datagami monthly salary sheet) --
// Standard Indian "30-day month" convention: per-day = gross ÷ 30, and the
// employee is paid for (30 − lopDays) days. Components are fixed % of gross.
// Net = earned + additions − insurance − professional tax − TDS (floored at 0).
export const SALARY_SPLIT = { basic: 0.4, hra: 0.16, other: 0.44 } as const;
export const DAYS_IN_MONTH = 30;
export const DEFAULT_PROFESSIONAL_TAX = 200; // ₹200/mo (Maharashtra PT), 0 for non-salaried

export type PayInput = {
  gross: number;
  lopDays: number;
  insurance?: number;
  professionalTax?: number;
  tds?: number;
  additions?: number;
  daysInMonth?: number;
};
export type PayComputed = {
  gross: number;
  basic: number;
  hra: number;
  otherAllowance: number;
  perDay: number;
  lopDays: number;
  daysWorked: number;
  earnedGross: number;
  insurance: number;
  professionalTax: number;
  tds: number;
  additions: number;
  netPay: number;
};

export function computePay(i: PayInput): PayComputed {
  const days = i.daysInMonth ?? DAYS_IN_MONTH;
  const gross = Math.max(0, i.gross);
  const lopDays = Math.min(days, Math.max(0, i.lopDays));
  const daysWorked = round2(days - lopDays);
  // Compute earned from gross directly (NOT rounded perDay) so full-month pay is exact.
  const earnedGross = round2((gross * daysWorked) / days);
  const insurance = Math.max(0, i.insurance ?? 0);
  const professionalTax = Math.max(0, i.professionalTax ?? 0);
  const tds = Math.max(0, i.tds ?? 0);
  const additions = i.additions ?? 0;
  const netPay = Math.max(0, round2(earnedGross + additions - insurance - professionalTax - tds));
  const basic = round2(gross * SALARY_SPLIT.basic);
  // HR policy: HRA is 40% of Basic (therefore 16% of Gross).
  const hra = round2(basic * 0.4);
  // Use the remainder so the three earnings heads always add back to Gross.
  const otherAllowance = round2(gross - basic - hra);
  return {
    gross,
    basic,
    hra,
    otherAllowance,
    perDay: round2(gross / days),
    lopDays,
    daysWorked,
    earnedGross,
    insurance,
    professionalTax,
    tds,
    additions,
    netPay,
  };
}

export type PayslipBreakdown = {
  gross: number;
  perDay: number;
  daysInMonth: number;
  presentDays: number;
  paidLeaveDays: number;
  // fromNotEmployed: days of the payroll month before joining / after leaving.
  // Optional: payslips saved before it existed don't carry it.
  lop: { fromDays: number; fromLate: number; fromNotEmployed?: number; total: number };
  employedDays?: number;
  // Earned-leave running balance for this payroll month (opening → closing).
  leave?: LeaveMonth;
  lateCount: number;
  daysWorked: number;
  earnedGross: number;
  basic: number;
  hra: number;
  otherAllowance: number;
  insurance: number;
  professionalTax: number;
  tds: number;
  additions: number;
  netPay: number;
};

export type PayslipLine = {
  employeeId: number;
  employeeCode: string;
  name: string;
  baseSalary: number; // gross
  perDay: number;
  presentDays: number;
  paidLeaveDays: number;
  lopDays: number;
  daysWorked: number;
  earnedGross: number;
  basic: number;
  hra: number;
  otherAllowance: number;
  insurance: number;
  professionalTax: number;
  tds: number;
  additions: number;
  lopAmount: number; // gross − earned (the loss-of-pay deduction)
  netPay: number;
  breakdown: PayslipBreakdown | null;
};

export type PayrollPreview = {
  year: number;
  month: number;
  cycleStart: string;
  cycleEnd: string;
  lines: PayslipLine[];
  totals: { base: number; lop: number; net: number };
  // Employed this payroll month but left off payroll: no gross salary set.
  excluded: { employeeId: number; employeeCode: string; name: string; reason: string }[];
  // Scanner absences / half-days / lates HR hasn't reviewed yet — they do not
  // affect pay until accepted (or re-marked) by HR.
  unreviewedScanner: { employeeId: number; employeeCode: string; name: string; absenceDays: number; lates: number }[];
};

// Payroll runs on Datagami's 26th → 25th payroll month (lib/hr/payroll-cycle.ts).
// The running leave-balance simulation is month-based, so it buckets every
// attendance day by the PAYROLL month it falls in, not its calendar month: the
// pay window and the leave months always agree. Payroll month 1 (January) starts
// on 26 December of the previous year, so those six days draw on the new year's
// leave.

// Absence days that draw from the leave balance (leave taken). WFH / official
// visit / comp-off / holiday / weekly-off are worked-or-paid and don't. ½ = 0.5.
const ABSENCE_TYPES: AttendanceDayType[] = ["absent", "paid-leave", "unpaid-leave"];
export function absenceUnits(dayType: AttendanceDayType): number {
  if (ABSENCE_TYPES.includes(dayType)) return 1;
  if (dayType === "half-day") return 0.5;
  return 0;
}

// Late-coming penalty: the first FREE_LATES_PER_MONTH late arrivals in a month are
// free; each one beyond that is paid as a half-day (0.5 loss-of-pay for that day).
export const FREE_LATES_PER_MONTH = 3;
export const lateLopDays = (lateCount: number) => Math.max(0, lateCount - FREE_LATES_PER_MONTH) * 0.5;

/** A day counts toward pay once a person stands behind it: any manual, leave or
 *  imported row, or a scanner row HR has reviewed (edited or accepted, which
 *  stamps `overridden_by_user_id`). Raw scanner absences and lates don't. */
export function isReviewedForPay(source: AttendanceSource, overriddenByUserId: number | null): boolean {
  return source !== "scanner" || overriddenByUserId != null;
}
/** Raw scanner late flags count only after HR has explicitly confirmed them. */
export const shouldCountLate = isReviewedForPay;

export type LeaveMonth = { opening: number; accrued: number; absences: number; closing: number };

/** Running Earned-leave balance for `targetMonth` (payroll months 1-12): leave
 *  accrues `monthlyAccrual` each month and accumulates; that month's absences
 *  draw it down; any overdraw is the month's LOP and floors the balance at 0 (no
 *  negative carry to next month). Also returns the balance brought forward into
 *  the month (opening) and carried out of it (closing), for HR to check against
 *  the accountant's figures. */
export function runningMonthLeave(
  absencesByMonth: Map<number, number>,
  startMonth: number,
  targetMonth: number,
  monthlyAccrual: number,
  carryForward: number,
): { lop: number; leave: LeaveMonth } {
  const none = { lop: 0, leave: { opening: 0, accrued: 0, absences: 0, closing: 0 } };
  if (targetMonth < startMonth) return none; // not yet employed
  let balance = carryForward;
  for (let m = startMonth; m <= targetMonth; m++) {
    const opening = balance;
    // Accrue unrounded so odd entitlements (e.g. 20/yr → 1.666…/mo) don't drift.
    balance += monthlyAccrual;
    const abs = absencesByMonth.get(m) ?? 0;
    const over = abs > balance ? round2(abs - balance) : 0;
    balance = over > 0 ? 0 : balance - abs;
    if (m === targetMonth) {
      return { lop: over, leave: { opening: round2(opening), accrued: round2(monthlyAccrual), absences: abs, closing: round2(balance) } };
    }
  }
  return none;
}

/** Loss-of-pay days for `targetMonth` from the running leave balance. */
export function runningMonthLop(
  absencesByMonth: Map<number, number>,
  startMonth: number,
  targetMonth: number,
  monthlyAccrual: number,
  carryForward: number,
): number {
  return runningMonthLeave(absencesByMonth, startMonth, targetMonth, monthlyAccrual, carryForward).lop;
}

/** Days of a payroll month an employee was on the rolls: from date of joining
 *  through date of leaving (both inclusive; null = open-ended).
 *
 *  `notEmployedDays` is the loss of pay for the rest, on the same 30-day basis
 *  as everything else: someone on the rolls for N days of a part month is paid
 *  for N days (at most 30). Payroll months run 28–31 calendar days, so taking
 *  the calendar days outside employment off 30 would under-pay a joiner in a
 *  31-day month and over-pay one in a 28-day month. A full month is never
 *  docked, whatever its length. */
export function employmentInCycle(
  doj: string | null,
  dol: string | null,
  dates: string[],
): { employedDays: number; notEmployedDays: number } {
  const employedDays = dates.filter((d) => (!doj || d >= doj) && (!dol || d <= dol)).length;
  const notEmployedDays = employedDays >= dates.length ? 0 : DAYS_IN_MONTH - Math.min(DAYS_IN_MONTH, employedDays);
  return { employedDays, notEmployedDays };
}

/** Whether a profile belongs on this payroll month, and if not, whether HR
 *  should be told (`reason`) or it is simply out of scope (`reason` null). */
export function payrollEligibility(
  e: { status: "active" | "inactive"; doj: string | null; dol: string | null; gross: number },
  dates: string[],
): { include: true; employedDays: number; notEmployedDays: number } | { include: false; reason: string | null } {
  // Deactivated with no leaving date: we can't tell when they stopped — keep
  // the old behaviour (off payroll). With a leaving date, pay the final month.
  if (e.status !== "active" && !e.dol) return { include: false, reason: null };
  const emp = employmentInCycle(e.doj, e.dol, dates);
  if (emp.employedDays === 0) return { include: false, reason: null };
  if (!(e.gross > 0)) return { include: false, reason: "No gross salary set" };
  return { include: true, ...emp };
}

type EmpInput = {
  id: number;
  code: string;
  name: string;
  base: number;
  insurance: number;
  professionalTax: number;
  tds: number;
  lopDays: number; // total LOP days = lopFromDays + lopFromLate + lopFromNotEmployed
  lopFromDays: number; // leave-overdraw LOP (running balance)
  lopFromLate: number; // late-coming penalty (0.5/day beyond the free allowance)
  lopFromNotEmployed?: number; // days of the payroll month before joining / after leaving
  employedDays?: number;
  leave?: LeaveMonth;
  presentDays: number;
  paidLeaveDays: number;
  lateCount: number;
};

/** Build one payslip line per employee from precomputed month figures. No DB access. */
export function computeLines(emps: EmpInput[]): PayslipLine[] {
  return emps
    .map((e) => {
      const pay = computePay({ gross: e.base, lopDays: e.lopDays, insurance: e.insurance, professionalTax: e.professionalTax, tds: e.tds });
      const lopAmount = round2(pay.gross - pay.earnedGross);
      const breakdown: PayslipBreakdown = {
        gross: pay.gross,
        perDay: pay.perDay,
        daysInMonth: DAYS_IN_MONTH,
        presentDays: e.presentDays,
        paidLeaveDays: e.paidLeaveDays,
        lop: { fromDays: e.lopFromDays, fromLate: e.lopFromLate, fromNotEmployed: e.lopFromNotEmployed ?? 0, total: e.lopDays },
        employedDays: e.employedDays,
        leave: e.leave,
        lateCount: e.lateCount,
        daysWorked: pay.daysWorked,
        earnedGross: pay.earnedGross,
        basic: pay.basic,
        hra: pay.hra,
        otherAllowance: pay.otherAllowance,
        insurance: pay.insurance,
        professionalTax: pay.professionalTax,
        tds: pay.tds,
        additions: pay.additions,
        netPay: pay.netPay,
      };
      return {
        employeeId: e.id,
        employeeCode: e.code,
        name: e.name,
        baseSalary: pay.gross,
        perDay: pay.perDay,
        presentDays: e.presentDays,
        paidLeaveDays: e.paidLeaveDays,
        lopDays: e.lopDays,
        daysWorked: pay.daysWorked,
        earnedGross: pay.earnedGross,
        basic: pay.basic,
        hra: pay.hra,
        otherAllowance: pay.otherAllowance,
        insurance: pay.insurance,
        professionalTax: pay.professionalTax,
        tds: pay.tds,
        additions: pay.additions,
        lopAmount,
        netPay: pay.netPay,
        breakdown,
      };
    })
    .sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
}

type AttendanceTally = {
  employeeId: number;
  date: string;
  dayType: AttendanceDayType;
  isLate: boolean;
  source: AttendanceSource;
  overriddenByUserId: number | null;
};
type MonthStats = { present: number; paidLeave: number; late: number };

/** Bucket a payroll year's attendance by PAYROLL month (26th → 25th):
 *  - absence units per employee per payroll month (raw scanner rows excluded:
 *    they count only once HR has reviewed them — re-marked or accepted), and
 *  - the target month's present / paid-leave / confirmed-late tallies.
 *  Rows outside payroll `year` are ignored. No DB access. */
export function tallyByPayrollMonth(
  rows: AttendanceTally[],
  year: number,
  month: number,
): { absByEmpMonth: Map<number, Map<number, number>>; monthStats: Map<number, MonthStats> } {
  const absByEmpMonth = new Map<number, Map<number, number>>();
  const monthStats = new Map<number, MonthStats>();
  for (const r of rows) {
    const pm = payrollMonthOf(r.date);
    if (pm.year !== year) continue;
    const m = pm.month;
    if (isReviewedForPay(r.source, r.overriddenByUserId)) {
      const mm = absByEmpMonth.get(r.employeeId) ?? new Map<number, number>();
      const u = absenceUnits(r.dayType);
      if (u > 0) mm.set(m, round2((mm.get(m) ?? 0) + u));
      absByEmpMonth.set(r.employeeId, mm);
    }
    if (m === month) {
      const st = monthStats.get(r.employeeId) ?? { present: 0, paidLeave: 0, late: 0 };
      if (PRESENT_TYPES.includes(r.dayType)) st.present += 1;
      else if (r.dayType === "half-day") st.present += 0.5;
      else if (r.dayType === "paid-leave") st.paidLeave += 1;
      // Scanner-derived flags are informational until HR explicitly edits them.
      // An exception edit records the HR user while preserving the scanner source
      // so it cannot later be mistaken for a manual leave-ledger contribution.
      if (r.isLate && shouldCountLate(r.source, r.overriddenByUserId)) st.late += 1;
      monthStats.set(r.employeeId, st);
    }
  }
  return { absByEmpMonth, monthStats };
}

/** First payroll month (1-12) of `year` an employee accrues leave in, from their
 *  date of joining: 1 if they joined before the year, 13 (never) if after it. */
export function accrualStartMonth(doj: string | null, year: number): number {
  if (!doj || !/^\d{4}-\d{2}-\d{2}/.test(doj)) return 1;
  const pm = payrollMonthOf(doj);
  if (pm.year < year) return 1;
  if (pm.year > year) return 13;
  return pm.month;
}

async function buildPreview(year: number, month: number): Promise<PayrollPreview> {
  const cycle = payrollCycle(year, month);
  // Payroll year `year` opens with payroll month 1 (26 Dec of year−1).
  const yearStart = payrollCycle(year, 1).start;

  const [empRows, recRows, [elType], balRows] = await Promise.all([
    // Active profiles, plus leavers whose last day falls in or after this month
    // (their final month is paid pro-rata even though they're deactivated).
    db
      .select({
        id: employeeProfiles.id,
        code: employeeProfiles.employeeCode,
        name: users.name,
        status: employeeProfiles.status,
        base: employeeProfiles.monthlySalary,
        insurance: employeeProfiles.insuranceMonthly,
        professionalTax: employeeProfiles.professionalTax,
        tds: employeeProfiles.tdsMonthly,
        doj: employeeProfiles.dateOfJoining,
        dol: employeeProfiles.dateOfLeaving,
      })
      .from(employeeProfiles)
      .innerJoin(users, eq(employeeProfiles.userId, users.id))
      .where(or(eq(employeeProfiles.status, "active"), gte(employeeProfiles.dateOfLeaving, cycle.start))),
    // All attendance from the payroll year's start through this payroll month —
    // needed for the running leave-balance simulation, not just this month.
    db
      .select({
        employeeId: attendanceRecords.employeeId,
        date: attendanceRecords.date,
        dayType: attendanceRecords.dayType,
        isLate: attendanceRecords.isLate,
        source: attendanceRecords.source,
        overriddenByUserId: attendanceRecords.overriddenByUserId,
      })
      .from(attendanceRecords)
      .where(and(gte(attendanceRecords.date, yearStart), lte(attendanceRecords.date, cycle.end))),
    db.select().from(leaveTypes).where(and(eq(leaveTypes.active, true), eq(leaveTypes.accrualMode, "monthly"))).orderBy(asc(leaveTypes.id)).limit(1),
    db
      .select({ employeeId: leaveBalances.employeeId, leaveTypeId: leaveBalances.leaveTypeId, entitlement: leaveBalances.entitlement, carriedForward: leaveBalances.carriedForward })
      .from(leaveBalances)
      .where(eq(leaveBalances.year, year)),
  ]);

  const defaultEntitlement = elType ? Number(elType.annualEntitlement) : 18;
  // Only the accruing (Earned) leave type's row drives the running balance.
  const balByEmp = new Map(balRows.filter((b) => !elType || b.leaveTypeId === elType.id).map((b) => [b.employeeId, b]));

  // Decide who is on this month's payroll, and how many days they were employed.
  const excluded: PayrollPreview["excluded"] = [];
  const onPayroll: { e: (typeof empRows)[number]; employedDays: number; notEmployedDays: number }[] = [];
  for (const e of empRows) {
    const elig = payrollEligibility({ status: e.status, doj: e.doj, dol: e.dol, gross: Number(e.base) }, cycle.dates);
    if (elig.include) onPayroll.push({ e, employedDays: elig.employedDays, notEmployedDays: elig.notEmployedDays });
    else if (elig.reason) excluded.push({ employeeId: e.id, employeeCode: e.code, name: e.name, reason: elig.reason });
  }

  // Ignore attendance outside each person's employment (before joining, after
  // leaving): those days are already unpaid via the not-employed LOP.
  const window = new Map(empRows.map((e) => [e.id, e]));
  const inWindow = recRows.filter((r) => {
    const e = window.get(r.employeeId);
    return !!e && (!e.doj || r.date >= e.doj) && (!e.dol || r.date <= e.dol);
  });

  // Per employee: absence units by payroll month (raw scanner excluded), plus this
  // payroll month's present / paid-leave / late tallies for the payslip breakdown.
  const { absByEmpMonth, monthStats } = tallyByPayrollMonth(inWindow, year, month);

  // Scanner exceptions in this month that HR hasn't reviewed (don't affect pay yet).
  const pendingByEmp = new Map<number, { absenceDays: number; lates: number }>();
  for (const r of inWindow) {
    if (r.date < cycle.start || isReviewedForPay(r.source, r.overriddenByUserId)) continue;
    const u = absenceUnits(r.dayType);
    if (!u && !r.isLate) continue;
    const p = pendingByEmp.get(r.employeeId) ?? { absenceDays: 0, lates: 0 };
    p.absenceDays = round2(p.absenceDays + u);
    if (r.isLate) p.lates += 1;
    pendingByEmp.set(r.employeeId, p);
  }
  const unreviewedScanner: PayrollPreview["unreviewedScanner"] = onPayroll
    .filter(({ e }) => pendingByEmp.has(e.id))
    .map(({ e }) => ({ employeeId: e.id, employeeCode: e.code, name: e.name, ...pendingByEmp.get(e.id)! }))
    .sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));

  const emps: EmpInput[] = onPayroll.map(({ e, employedDays, notEmployedDays }) => {
    const bal = balByEmp.get(e.id);
    const entitlement = bal?.entitlement != null ? Number(bal.entitlement) : defaultEntitlement;
    const monthlyAccrual = entitlement / 12;
    const carryForward = bal ? Number(bal.carriedForward) : 0;
    const startMonth = accrualStartMonth(e.doj ?? null, year);
    const st = monthStats.get(e.id) ?? { present: 0, paidLeave: 0, late: 0 };
    const { lop: lopFromDays, leave } = runningMonthLeave(absByEmpMonth.get(e.id) ?? new Map(), startMonth, month, monthlyAccrual, carryForward);
    const lopFromLate = lateLopDays(st.late);
    return {
      id: e.id,
      code: e.code,
      name: e.name,
      base: Number(e.base),
      insurance: Number(e.insurance),
      professionalTax: Number(e.professionalTax),
      tds: Number(e.tds),
      lopDays: round2(lopFromDays + lopFromLate + notEmployedDays),
      lopFromDays,
      lopFromLate,
      lopFromNotEmployed: notEmployedDays,
      employedDays,
      leave,
      presentDays: st.present,
      paidLeaveDays: st.paidLeave,
      lateCount: st.late,
    };
  });

  const lines = computeLines(emps);
  const totals = lines.reduce(
    (t, l) => ({ base: t.base + l.baseSalary, lop: t.lop + l.lopAmount, net: t.net + l.netPay }),
    { base: 0, lop: 0, net: 0 },
  );
  excluded.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
  return {
    year,
    month,
    cycleStart: cycle.start,
    cycleEnd: cycle.end,
    lines,
    totals: { base: round2(totals.base), lop: round2(totals.lop), net: round2(totals.net) },
    excluded,
    unreviewedScanner,
  };
}

/** Live preview for a cycle (does not persist). */
export async function previewPayroll(user: SessionUser, year: number, month: number): Promise<PayrollPreview> {
  assertHrAccess(user);
  return buildPreview(year, month);
}

export type PayrollRunRow = { id: number; month: number; year: number; status: "draft" | "finalized"; createdAt: Date; finalizedAt: Date | null; employees: number; totalNet: number };

/** All runs, newest cycle first, with a net-pay rollup. */
export async function listPayrollRuns(user: SessionUser): Promise<PayrollRunRow[]> {
  assertHrAccess(user);
  const rows = await db
    .select({
      id: payrollRuns.id,
      month: payrollRuns.month,
      year: payrollRuns.year,
      status: payrollRuns.status,
      createdAt: payrollRuns.createdAt,
      finalizedAt: payrollRuns.finalizedAt,
      employees: sql<number>`count(${payslips.id})::int`,
      totalNet: sql<string>`coalesce(sum(${payslips.netPay}), 0)`,
    })
    .from(payrollRuns)
    .leftJoin(payslips, eq(payslips.runId, payrollRuns.id))
    .groupBy(payrollRuns.id)
    .orderBy(desc(payrollRuns.year), desc(payrollRuns.month));
  return rows.map((r) => ({ ...r, totalNet: Number(r.totalNet) }));
}

export type PayrollRunDetail = {
  run: { id: number; month: number; year: number; status: "draft" | "finalized"; cycleStart: string; cycleEnd: string; finalizedAt: Date | null };
  lines: PayslipLine[];
  totals: { base: number; lop: number; net: number };
};

/** A saved run with its payslip lines (from the persisted breakdown). */
export async function getPayrollRun(user: SessionUser, runId: number): Promise<PayrollRunDetail | null> {
  assertHrAccess(user);
  const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, runId)).limit(1);
  if (!run) return null;
  const rows = await db
    .select({
      employeeId: payslips.employeeId,
      code: employeeProfiles.employeeCode,
      name: users.name,
      baseSalary: payslips.baseSalary,
      perDay: payslips.perDay,
      presentDays: payslips.presentDays,
      paidLeaveDays: payslips.paidLeaveDays,
      lopDays: payslips.lopDays,
      daysWorked: payslips.daysWorked,
      earnedGross: payslips.earnedGross,
      basic: payslips.basic,
      hra: payslips.hra,
      otherAllowance: payslips.otherAllowance,
      insurance: payslips.insurance,
      professionalTax: payslips.professionalTax,
      tds: payslips.tds,
      additions: payslips.additions,
      lopAmount: payslips.lopAmount,
      netPay: payslips.netPay,
      breakdown: payslips.breakdown,
    })
    .from(payslips)
    .innerJoin(employeeProfiles, eq(payslips.employeeId, employeeProfiles.id))
    .innerJoin(users, eq(employeeProfiles.userId, users.id))
    .where(eq(payslips.runId, runId))
    .orderBy(employeeProfiles.employeeCode);

  const cycle = payrollCycle(run.year, run.month);
  const lines: PayslipLine[] = rows.map((r) => ({
    employeeId: r.employeeId,
    employeeCode: r.code,
    name: r.name,
    baseSalary: Number(r.baseSalary),
    perDay: Number(r.perDay),
    presentDays: Number(r.presentDays),
    paidLeaveDays: Number(r.paidLeaveDays),
    lopDays: Number(r.lopDays),
    daysWorked: Number(r.daysWorked),
    earnedGross: Number(r.earnedGross),
    basic: Number(r.basic),
    hra: Number(r.hra),
    otherAllowance: Number(r.otherAllowance),
    insurance: Number(r.insurance),
    professionalTax: Number(r.professionalTax),
    tds: Number(r.tds),
    additions: Number(r.additions),
    lopAmount: Number(r.lopAmount),
    netPay: Number(r.netPay),
    breakdown: (r.breakdown as PayslipBreakdown | null),
  }));
  const totals = lines.reduce(
    (t, l) => ({ base: t.base + l.baseSalary, lop: t.lop + l.lopAmount, net: t.net + l.netPay }),
    { base: 0, lop: 0, net: 0 },
  );
  return {
    run: { id: run.id, month: run.month, year: run.year, status: run.status, cycleStart: cycle.start, cycleEnd: cycle.end, finalizedAt: run.finalizedAt },
    lines,
    totals: { base: round2(totals.base), lop: round2(totals.lop), net: round2(totals.net) },
  };
}

/** The saved run detail for a cycle (year, month), or null if none generated yet. */
export async function getRunForCycle(user: SessionUser, year: number, month: number): Promise<PayrollRunDetail | null> {
  assertHrAccess(user);
  const [run] = await db.select({ id: payrollRuns.id }).from(payrollRuns).where(and(eq(payrollRuns.month, month), eq(payrollRuns.year, year))).limit(1);
  return run ? getPayrollRun(user, run.id) : null;
}

/** Generate (or regenerate) a DRAFT run + payslips for a cycle. Refuses to touch a finalized run. */
export async function generatePayrollRun(user: SessionUser, year: number, month: number): Promise<{ runId: number; employees: number }> {
  assertHrAccess(user);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new UserError("Invalid month.");
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new UserError("Invalid year.");

  const [existing] = await db.select().from(payrollRuns).where(and(eq(payrollRuns.month, month), eq(payrollRuns.year, year))).limit(1);
  if (existing?.status === "finalized") throw new UserError("This cycle is finalized and can't be regenerated.");

  const preview = await buildPreview(year, month);

  // Upsert the run (draft), then replace its payslips. neon-http has no interactive
  // transactions, so this runs as discrete statements — safe because a draft run's
  // slips are fully derived and idempotent per (year, month).
  let runId = existing?.id;
  if (runId) {
    await db.update(payrollRuns).set({ status: "draft", generatedByUserId: user.id, updatedBy: user.id }).where(eq(payrollRuns.id, runId));
    await stampedDeleteWhere(payslips, eq(payslips.runId, runId), user.id);
  } else {
    const [ins] = await db.insert(payrollRuns).values({ month, year, status: "draft", generatedByUserId: user.id, createdBy: user.id, updatedBy: user.id }).returning({ id: payrollRuns.id });
    runId = ins.id;
  }

  if (preview.lines.length) {
    await db.insert(payslips).values(
      preview.lines.map((l) => ({
        runId: runId!,
        employeeId: l.employeeId,
        baseSalary: String(l.baseSalary),
        workingDays: String(DAYS_IN_MONTH),
        presentDays: String(l.presentDays),
        paidLeaveDays: String(l.paidLeaveDays),
        lopDays: String(l.lopDays),
        lopAmount: String(l.lopAmount),
        perDay: String(l.perDay),
        daysWorked: String(l.daysWorked),
        earnedGross: String(l.earnedGross),
        basic: String(l.basic),
        hra: String(l.hra),
        otherAllowance: String(l.otherAllowance),
        insurance: String(l.insurance),
        professionalTax: String(l.professionalTax),
        tds: String(l.tds),
        additions: String(l.additions),
        netPay: String(l.netPay),
        breakdown: l.breakdown,
        createdBy: user.id,
        updatedBy: user.id,
      })),
    );
  }
  return { runId: runId!, employees: preview.lines.length };
}

/** HR accepts this payroll month's scanner marks as reviewed, so its absences,
 *  half-days and lates start counting toward pay. Stamps
 *  `overridden_by_user_id` on still-unreviewed scanner rows (which also protects
 *  them from being overwritten by a later scanner upload). Refused once the
 *  month's payroll is finalized. */
export async function acceptScannerDays(user: SessionUser, year: number, month: number): Promise<{ accepted: number }> {
  assertHrAccess(user);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new UserError("Invalid month.");
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new UserError("Invalid year.");
  const [run] = await db.select({ status: payrollRuns.status }).from(payrollRuns).where(and(eq(payrollRuns.month, month), eq(payrollRuns.year, year))).limit(1);
  if (run?.status === "finalized") throw new UserError("This month's payroll is finalized; its attendance can't be accepted now.");
  const cycle = payrollCycle(year, month);
  const rows = await db
    .update(attendanceRecords)
    .set({ overriddenByUserId: user.id, updatedBy: user.id })
    .where(and(
      eq(attendanceRecords.source, "scanner"),
      isNull(attendanceRecords.overriddenByUserId),
      gte(attendanceRecords.date, cycle.start),
      lte(attendanceRecords.date, cycle.end),
    ))
    .returning({ id: attendanceRecords.id });
  return { accepted: rows.length };
}

/** Lock a draft run. */
export async function finalizePayrollRun(user: SessionUser, runId: number): Promise<void> {
  assertHrAccess(user);
  const res = await db
    .update(payrollRuns)
    .set({ status: "finalized", finalizedAt: sql`now()`, updatedBy: user.id })
    .where(and(eq(payrollRuns.id, runId), eq(payrollRuns.status, "draft")))
    .returning({ id: payrollRuns.id });
  if (!res.length) throw new UserError("Run not found or already finalized.");
}

export type MyPayslip = {
  runId: number;
  employeeName: string;
  employeeCode: string;
  designation: string | null;
  dateOfJoining: string | null;
  month: number;
  year: number;
  cycleStart: string;
  cycleEnd: string;
  baseSalary: number; // gross
  perDay: number;
  daysWorked: number;
  earnedGross: number;
  presentDays: number;
  paidLeaveDays: number;
  lopDays: number;
  lopAmount: number;
  basic: number;
  hra: number;
  otherAllowance: number;
  insurance: number;
  professionalTax: number;
  tds: number;
  additions: number;
  netPay: number;
  breakdown: PayslipBreakdown | null;
};

/** Self-service: the signed-in employee's FINALIZED payslips, newest first. */
export async function getMyPayslips(user: SessionUser): Promise<{ isEmployee: boolean; slips: MyPayslip[] }> {
  const emp = await getEmployeeForUser(user.id);
  if (!emp) return { isEmployee: false, slips: [] };
  const rows = await db
    .select({
      runId: payrollRuns.id,
      month: payrollRuns.month,
      year: payrollRuns.year,
      designation: employeeProfiles.designation,
      dateOfJoining: employeeProfiles.dateOfJoining,
      baseSalary: payslips.baseSalary,
      perDay: payslips.perDay,
      daysWorked: payslips.daysWorked,
      earnedGross: payslips.earnedGross,
      presentDays: payslips.presentDays,
      paidLeaveDays: payslips.paidLeaveDays,
      lopDays: payslips.lopDays,
      lopAmount: payslips.lopAmount,
      basic: payslips.basic,
      hra: payslips.hra,
      otherAllowance: payslips.otherAllowance,
      insurance: payslips.insurance,
      professionalTax: payslips.professionalTax,
      tds: payslips.tds,
      additions: payslips.additions,
      netPay: payslips.netPay,
      breakdown: payslips.breakdown,
    })
    .from(payslips)
    .innerJoin(payrollRuns, eq(payslips.runId, payrollRuns.id))
    .innerJoin(employeeProfiles, eq(payslips.employeeId, employeeProfiles.id))
    .where(and(eq(payslips.employeeId, emp.employeeId), eq(payrollRuns.status, "finalized")))
    .orderBy(desc(payrollRuns.year), desc(payrollRuns.month));

  const slips: MyPayslip[] = rows.map((r) => {
    const cycle = payrollCycle(r.year, r.month);
    return {
      runId: r.runId,
      employeeName: emp.name,
      employeeCode: emp.employeeCode,
      designation: r.designation,
      dateOfJoining: r.dateOfJoining,
      month: r.month,
      year: r.year,
      cycleStart: cycle.start,
      cycleEnd: cycle.end,
      baseSalary: Number(r.baseSalary),
      perDay: Number(r.perDay),
      daysWorked: Number(r.daysWorked),
      earnedGross: Number(r.earnedGross),
      presentDays: Number(r.presentDays),
      paidLeaveDays: Number(r.paidLeaveDays),
      lopDays: Number(r.lopDays),
      lopAmount: Number(r.lopAmount),
      basic: Number(r.basic),
      hra: Number(r.hra),
      otherAllowance: Number(r.otherAllowance),
      insurance: Number(r.insurance),
      professionalTax: Number(r.professionalTax),
      tds: Number(r.tds),
      additions: Number(r.additions),
      netPay: Number(r.netPay),
      breakdown: (r.breakdown as PayslipBreakdown | null),
    };
  });
  return { isEmployee: true, slips };
}
