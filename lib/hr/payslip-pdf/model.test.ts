import { describe, expect, it } from "vitest";
import { formatInr, payslipFileName, payslipTotals } from "./model";
import { SAMPLE_PAYSLIP } from "./fixture";

describe("formatInr", () => {
  it("shows ₹ with Indian grouping and two decimals, like the screen", () => {
    expect(formatInr(55300)).toBe("₹55,300.00");
    expect(formatInr(10500000)).toBe("₹1,05,00,000.00");
    expect(formatInr(0)).toBe("₹0.00");
    expect(formatInr(1234.5)).toBe("₹1,234.50");
  });
});

describe("payslipFileName", () => {
  it("names the file by employee code and payroll month", () => {
    expect(payslipFileName({ employeeCode: "DG001", year: 2026, month: 12, draft: false })).toBe("Payslip-DG001-2026-12.pdf");
    expect(payslipFileName({ employeeCode: "DG001", year: 2027, month: 3, draft: false })).toBe("Payslip-DG001-2027-03.pdf");
  });
  it("marks drafts in the name", () => {
    expect(payslipFileName({ employeeCode: "DG001", year: 2026, month: 12, draft: true })).toBe("Payslip-DG001-2026-12-DRAFT.pdf");
  });
  it("keeps the header safe whatever the code holds", () => {
    expect(payslipFileName({ employeeCode: 'D"G/0 01\r\n', year: 2026, month: 12, draft: false })).toBe("Payslip-D-G-0-01-2026-12.pdf");
    expect(payslipFileName({ employeeCode: "", year: 2026, month: 12, draft: false })).toBe("Payslip-2026-12.pdf");
  });
});

describe("payslipTotals — the same sums the on-screen payslip shows", () => {
  it("earnings = gross + additions; deductions include loss of pay", () => {
    const t = payslipTotals(SAMPLE_PAYSLIP);
    expect(t.earnings).toBe(SAMPLE_PAYSLIP.baseSalary + SAMPLE_PAYSLIP.additions);
    expect(t.deductions).toBe(
      SAMPLE_PAYSLIP.lopAmount + SAMPLE_PAYSLIP.insurance + SAMPLE_PAYSLIP.professionalTax + SAMPLE_PAYSLIP.tds,
    );
    expect(t.earnings - t.deductions).toBeCloseTo(SAMPLE_PAYSLIP.netPay, 2);
  });
});
