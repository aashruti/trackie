import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/config";
import { Topbar } from "@/components/shell/topbar";
import { currentPayrollMonth, parsePayrollMonthParam, payrollMonthLabel } from "@/lib/hr/payroll-cycle";
import { getYearContext } from "@/lib/dal/years";
import { getMyAttendanceMonth } from "@/lib/dal/hr/attendance";
import { getOrCreateEmployeeForUser } from "@/lib/dal/hr/leave";
import { MyAttendanceView } from "@/components/hr/my-attendance";

export default async function MyAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const session = await auth();
  const user = session!.user;
  const { currentYear: YEAR, years } = await getYearContext();
  const actor = { id: Number(user.id), roles: user.roles };

  const { month } = await searchParams;
  // Payroll month (26th → 25th); defaults to the one containing today.
  const { year: y, month: m } = parsePayrollMonthParam(month, currentPayrollMonth());

  // Provision a profile on first access (same as /me/leave) so any user has an
  // attendance view; a deactivated employee gets null and is still redirected.
  await getOrCreateEmployeeForUser(actor.id);
  const data = await getMyAttendanceMonth(actor, y, m);
  if (!data.isEmployee) redirect("/dashboard");

  return (
    <>
      <Topbar section="Me" title="My attendance" user={user} years={years} currentYear={YEAR} />
      <main className="mx-auto w-full max-w-[1440px] px-6 py-6">
        <MyAttendanceView data={data} monthLabel={payrollMonthLabel(y, m)} year={y} month={m} />
      </main>
    </>
  );
}
