import "server-only";

import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { employeeProfiles, payrollRuns, payslips, users } from "@/lib/db/schema";
import { canManageHr, type SessionUser } from "@/lib/dal/authz";
import { getEmployeeForUser } from "./leave";
import type { PayslipBreakdown } from "./payroll";
import { payrollCycle } from "@/lib/hr/payroll-cycle";
import type { PayslipPdfData } from "@/lib/hr/payslip-pdf/model";

const isId = (n: number) => Number.isInteger(n) && n > 0;

/**
 * One payslip line for the PDF download, or null when it doesn't exist or the
 * user may not see it (the route answers 404 either way, so a refusal never
 * reveals that a payslip exists).
 *
 * - HR / super-admin: any line of any saved run; a run that isn't finalized is
 *   returned with `draft: true`.
 * - Everyone else: only their own line, and only once the run is finalized
 *   (the same rule as `getMyPayslips`).
 */
export async function getPayslipForPdf(user: SessionUser, runId: number, employeeId: number): Promise<PayslipPdfData | null> {
  if (!isId(runId) || !isId(employeeId)) return null;
  const hr = canManageHr(user);

  const [self, rows] = await Promise.all([
    hr ? null : getEmployeeForUser(user.id),
    db
      .select({
        runId: payrollRuns.id,
        month: payrollRuns.month,
        year: payrollRuns.year,
        status: payrollRuns.status,
        employeeId: payslips.employeeId,
        employeeCode: employeeProfiles.employeeCode,
        employeeName: users.name,
        designation: employeeProfiles.designation,
        dateOfJoining: employeeProfiles.dateOfJoining,
        pan: employeeProfiles.pan,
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
      .innerJoin(users, eq(employeeProfiles.userId, users.id))
      .where(and(
        eq(payslips.runId, runId),
        eq(payslips.employeeId, employeeId),
        ...(hr ? [] : [eq(payrollRuns.status, "finalized")]),
      ))
      .limit(1),
  ]);

  if (!hr && self?.employeeId !== employeeId) return null;
  const r = rows[0];
  if (!r) return null;

  const cycle = payrollCycle(r.year, r.month);
  return {
    runId: r.runId,
    employeeId: r.employeeId,
    employeeName: r.employeeName,
    employeeCode: r.employeeCode,
    designation: r.designation,
    dateOfJoining: r.dateOfJoining,
    pan: r.pan?.trim() || null,
    draft: r.status !== "finalized",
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
    breakdown: r.breakdown as PayslipBreakdown | null,
  };
}
