import { auth } from "@/lib/auth/config";
import { Topbar } from "@/components/shell/topbar";
import { currentPayrollMonth, parsePayrollMonthParam, payrollMonthLabel } from "@/lib/hr/payroll-cycle";
import { getYearContext } from "@/lib/dal/years";
import { canManageHr } from "@/lib/dal/authz";
import { previewPayroll, getRunForCycle, listPayrollRuns } from "@/lib/dal/hr/payroll";
import { PayrollManager } from "@/components/hr/payroll-manager";

export default async function HrPayrollPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const session = await auth();
  const user = session!.user;
  const { currentYear: YEAR, years } = await getYearContext();
  const actor = { id: Number(user.id), roles: user.roles };

  if (!canManageHr(actor)) {
    return (
      <>
        <Topbar section="HR" title="Payroll" user={user} years={years} currentYear={YEAR} />
        <main className="mx-auto w-full max-w-[1440px] px-6 py-6">
          <p className="text-sm text-text-secondary">Payroll is available to HR / Super Admin only.</p>
        </main>
      </>
    );
  }

  const { month } = await searchParams;
  // Payroll month (26th → 25th); defaults to the one containing today.
  const { year: y, month: m } = parsePayrollMonthParam(month, currentPayrollMonth());

  const [preview, savedRun, runs] = await Promise.all([
    previewPayroll(actor, y, m),
    getRunForCycle(actor, y, m),
    listPayrollRuns(actor),
  ]);

  return (
    <>
      <Topbar section="HR" title="Payroll" user={user} years={years} currentYear={YEAR} />
      <main className="mx-auto w-full max-w-[1440px] px-6 py-6">
        <PayrollManager preview={preview} savedRun={savedRun} runs={runs} year={y} month={m} monthLabel={payrollMonthLabel(y, m)} />
      </main>
    </>
  );
}
