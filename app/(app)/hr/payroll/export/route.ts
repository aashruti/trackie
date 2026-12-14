import * as XLSX from "xlsx";
import { auth } from "@/lib/auth/config";
import { canManageHr } from "@/lib/dal/authz";
import { previewPayroll, getRunForCycle } from "@/lib/dal/hr/payroll";
import { formatCycleRange } from "@/lib/hr/payroll-cycle";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function GET(req: Request) {
  const session = await auth();
  const user = session?.user;
  const actor = user ? { id: Number(user.id), roles: user.roles } : null;
  if (!actor || !canManageHr(actor)) return new Response("Forbidden", { status: 403 });

  const url = new URL(req.url);
  const year = Number(url.searchParams.get("year"));
  const month = Number(url.searchParams.get("month"));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return new Response("Bad request", { status: 400 });
  }

  // Prefer the persisted run; fall back to the live preview if none was generated.
  const saved = await getRunForCycle(actor, year, month);
  const lines = saved ? saved.lines : (await previewPayroll(actor, year, month)).lines;
  const totals = saved
    ? saved.totals
    : lines.reduce((t, l) => ({ base: t.base + l.baseSalary, lop: t.lop + l.lopAmount, net: t.net + l.netPay }), { base: 0, lop: 0, net: 0 });

  const header = [
    "Code", "Employee", "Gross", "Basic (40%)", "HRA (40% of Basic)", "Other allowance", "Per day",
    "Present days", "Paid leave days", "LOP: leave overdraw", "LOP: late", "LOP: not employed", "LOP days", "Days worked",
    "Earned", "LOP amount", "Insurance", "Professional tax", "Tax deduction", "Additions", "Net pay",
    "Leave b/f", "Leave accrued", "Leave absences", "Leave c/f",
  ];
  const body = lines.map((l) => {
    const b = l.breakdown;
    return [
      l.employeeCode, l.name, l.baseSalary, l.basic, l.hra, l.otherAllowance, l.perDay,
      l.presentDays, l.paidLeaveDays, b?.lop.fromDays ?? "", b?.lop.fromLate ?? "", b?.lop.fromNotEmployed ?? "", l.lopDays, l.daysWorked,
      l.earnedGross, l.lopAmount, l.insurance, l.professionalTax, l.tds, l.additions, l.netPay,
      b?.leave?.opening ?? "", b?.leave?.accrued ?? "", b?.leave?.absences ?? "", b?.leave?.closing ?? "",
    ];
  });
  const sum = (f: (l: (typeof lines)[number]) => number) => Math.round(lines.reduce((t, l) => t + f(l), 0) * 100) / 100;
  const totalRow = [
    "", "TOTAL", totals.base, sum((l) => l.basic), sum((l) => l.hra), sum((l) => l.otherAllowance), "",
    "", "", "", "", "", sum((l) => l.lopDays), "",
    sum((l) => l.earnedGross), sum((l) => l.lopAmount), sum((l) => l.insurance), sum((l) => l.professionalTax), sum((l) => l.tds), sum((l) => l.additions), totals.net,
    "", "", "", "",
  ];
  const status = saved ? saved.run.status : "preview";

  const ws = XLSX.utils.aoa_to_sheet([
    [`Payroll — ${MONTHS[month - 1]} ${year}, ${formatCycleRange(year, month)} (${status})`],
    [],
    header,
    ...body,
    [],
    totalRow,
  ]);
  ws["!cols"] = [{ wch: 8 }, { wch: 22 }, ...Array(header.length - 2).fill({ wch: 11 })];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `${MONTHS[month - 1]} ${year}`);
  const buf: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="payroll-${year}-${String(month).padStart(2, "0")}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
