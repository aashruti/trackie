import { auth } from "@/lib/auth/config";
import { Topbar } from "@/components/shell/topbar";
import { currentPayrollMonth, parsePayrollMonthParam, payrollMonthLabel } from "@/lib/hr/payroll-cycle";
import { getYearContext } from "@/lib/dal/years";
import { canManageHr } from "@/lib/dal/authz";
import { getMonthGrid, listActiveEmployees } from "@/lib/dal/hr/attendance";
import { AttendanceManager } from "@/components/hr/attendance-manager";

export default async function HrAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const session = await auth();
  const user = session!.user;
  const { currentYear: YEAR, years } = await getYearContext();
  const actor = { id: Number(user.id), roles: user.roles };

  if (!canManageHr(actor)) {
    return (
      <>
        <Topbar section="HR" title="Attendance" user={user} years={years} currentYear={YEAR} />
        <main className="mx-auto w-full max-w-[1440px] px-6 py-6">
          <p className="text-sm text-text-secondary">Attendance is available to HR / Super Admin only.</p>
        </main>
      </>
    );
  }

  const { month } = await searchParams;
  // Payroll month (26th → 25th); defaults to the one containing today.
  const { year: y, month: m } = parsePayrollMonthParam(month, currentPayrollMonth());

  const [grid, employees] = await Promise.all([getMonthGrid(actor, y, m), listActiveEmployees(actor)]);

  return (
    <>
      <Topbar section="HR" title="Attendance" user={user} years={years} currentYear={YEAR} />
      <main className="mx-auto w-full max-w-[1440px] px-6 py-6">
        <AttendanceManager grid={grid} employees={employees} year={y} month={m} monthLabel={payrollMonthLabel(y, m)} />
      </main>
    </>
  );
}
