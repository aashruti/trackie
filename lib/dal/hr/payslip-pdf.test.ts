import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users, employeeProfiles, payrollRuns, payslips } from "@/lib/db/schema";
import { getPayslipForPdf } from "./payslip-pdf";

// Against the local DB, in a far-future year no real run uses.
describe("getPayslipForPdf — who may download which payslip", () => {
  const RUN = String(Date.now()).slice(-7);
  const Y = 3000 + (Number(RUN) % 1000);
  const userIds: number[] = [];
  const empIds: number[] = [];
  const runIds: number[] = [];
  const u: Record<"A" | "B" | "HR" | "NOPROFILE", number> = { A: 0, B: 0, HR: 0, NOPROFILE: 0 };
  const e: Record<"A" | "B", number> = { A: 0, B: 0 };
  let finalRun = 0;
  let draftRun = 0;

  const leave = { opening: 4, accrued: 1.5, absences: 1, closing: 4.5 };
  const slip = (runId: number, employeeId: number, net: string) => ({
    runId, employeeId, baseSalary: "60000", workingDays: "30", presentDays: "27", paidLeaveDays: "2", lopDays: "1",
    lopAmount: "2000", perDay: "2000", daysWorked: "29", earnedGross: "58000", basic: "24000", hra: "9600",
    otherAllowance: "26400", insurance: "500", professionalTax: "200", tds: "2000", additions: "0", netPay: net,
    breakdown: { leave },
  });

  beforeAll(async () => {
    const mkUser = async (key: string) => {
      const [row] = await db.insert(users)
        .values({ name: `PdfSlip ${key} ${RUN}`, email: `pdfslip-${key.toLowerCase()}-${RUN}@test.local`, passwordHash: "x", role: "viewer" })
        .returning({ id: users.id });
      userIds.push(row.id);
      return row.id;
    };
    u.A = await mkUser("A");
    u.B = await mkUser("B");
    u.HR = await mkUser("HR");
    u.NOPROFILE = await mkUser("NOPROFILE");
    const profiles = await db.insert(employeeProfiles).values([
      { userId: u.A, employeeCode: `PA${RUN}`, status: "active", designation: "Analyst", dateOfJoining: "2024-01-15", pan: "ABCDE1234F" },
      { userId: u.B, employeeCode: `PB${RUN}`, status: "active" },
    ]).returning({ id: employeeProfiles.id });
    [e.A, e.B] = profiles.map((p) => p.id);
    empIds.push(e.A, e.B);

    const runs = await db.insert(payrollRuns).values([
      { year: Y, month: 11, status: "finalized", finalizedAt: new Date() },
      { year: Y, month: 12, status: "draft" },
    ]).returning({ id: payrollRuns.id });
    [finalRun, draftRun] = runs.map((r) => r.id);
    runIds.push(finalRun, draftRun);

    await db.insert(payslips).values([
      slip(finalRun, e.A, "55300"),
      slip(finalRun, e.B, "41000"),
      slip(draftRun, e.A, "55300"),
    ]);
  });

  afterAll(async () => {
    if (runIds.length) await db.delete(payrollRuns).where(inArray(payrollRuns.id, runIds)); // cascades payslips
    if (empIds.length) await db.delete(employeeProfiles).where(inArray(employeeProfiles.id, empIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  });

  const employee = (id: number) => ({ id, roles: [] });
  const hr = () => ({ id: u.HR, roles: ["hr" as const] });

  it("gives an employee their own finalized payslip, with PAN and the leave balance", async () => {
    const s = await getPayslipForPdf(employee(u.A), finalRun, e.A);
    expect(s).not.toBeNull();
    expect(s).toMatchObject({
      runId: finalRun, employeeId: e.A, employeeCode: `PA${RUN}`, employeeName: `PdfSlip A ${RUN}`,
      designation: "Analyst", dateOfJoining: "2024-01-15", pan: "ABCDE1234F",
      year: Y, month: 11, cycleStart: `${Y}-10-26`, cycleEnd: `${Y}-11-25`,
      baseSalary: 60000, lopAmount: 2000, netPay: 55300, draft: false,
    });
    expect(s!.breakdown?.leave).toEqual(leave);
  });

  it("refuses an employee someone else's payslip", async () => {
    expect(await getPayslipForPdf(employee(u.A), finalRun, e.B)).toBeNull();
    expect(await getPayslipForPdf(employee(u.B), finalRun, e.A)).toBeNull();
  });

  it("refuses an employee their own payslip from a run that isn't finalized", async () => {
    expect(await getPayslipForPdf(employee(u.A), draftRun, e.A)).toBeNull();
  });

  it("refuses a user with no employee profile", async () => {
    expect(await getPayslipForPdf(employee(u.NOPROFILE), finalRun, e.A)).toBeNull();
  });

  it("gives HR any line, marking a draft run's payslip as a draft", async () => {
    const other = await getPayslipForPdf(hr(), finalRun, e.B);
    expect(other).toMatchObject({ employeeId: e.B, netPay: 41000, draft: false, pan: null, designation: null });
    const draft = await getPayslipForPdf(hr(), draftRun, e.A);
    expect(draft).toMatchObject({ employeeId: e.A, month: 12, draft: true });
  });

  it("returns null for a missing line or a malformed id, even for HR", async () => {
    expect(await getPayslipForPdf(hr(), draftRun, e.B)).toBeNull();
    expect(await getPayslipForPdf(hr(), 0, e.A)).toBeNull();
    expect(await getPayslipForPdf(hr(), Number.NaN, e.A)).toBeNull();
    expect(await getPayslipForPdf(hr(), finalRun, 1.5)).toBeNull();
  });
});
