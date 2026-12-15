import type { MyPayslip } from "@/lib/dal/hr/payroll";

// Pure payslip-PDF model: shared by the data layer, the renderer, the route and
// tests, so it stays free of DB, Node and Next.js imports.

/** One employee's payslip as printed: the on-screen payslip plus PAN and the run's status. */
export type PayslipPdfData = MyPayslip & {
  employeeId: number;
  pan: string | null;
  /** The run is not finalized yet: the PDF is watermarked DRAFT. */
  draft: boolean;
};

/** ₹ with Indian grouping and two decimals, exactly as the on-screen payslip prints it. */
export const formatInr = (n: number) =>
  "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "Payslip-DG001-2026-12.pdf" (a draft adds "-DRAFT"). The code is reduced to a header-safe set. */
export function payslipFileName(p: { employeeCode: string; year: number; month: number; draft: boolean }): string {
  const code = p.employeeCode.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const parts = ["Payslip", ...(code ? [code] : []), String(p.year), String(p.month).padStart(2, "0")];
  if (p.draft) parts.push("DRAFT");
  return `${parts.join("-")}.pdf`;
}

/** The totals the on-screen payslip shows: earnings = gross + additions, deductions include loss of pay. */
export function payslipTotals(s: Pick<PayslipPdfData, "baseSalary" | "additions" | "lopAmount" | "insurance" | "professionalTax" | "tds">) {
  return {
    earnings: s.baseSalary + s.additions,
    deductions: s.lopAmount + s.insurance + s.professionalTax + s.tds,
  };
}
