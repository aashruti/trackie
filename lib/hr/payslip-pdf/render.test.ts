import { describe, expect, it } from "vitest";
import { NET_WORDS_WIDTH, measureNetPayWords, renderPayslipPdf } from "./render";
import { SAMPLE_PAYSLIP } from "./fixture";

const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
const pageCount = (b: Uint8Array) => (text(b).match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe("renderPayslipPdf", () => {
  it("produces a one-page PDF", async () => {
    const pdf = await renderPayslipPdf(SAMPLE_PAYSLIP);
    expect(text(pdf.subarray(0, 5))).toBe("%PDF-");
    expect(pageCount(pdf)).toBe(1);
  });

  it("embeds a font that maps a glyph to ₹ (U+20B9), so the rupee sign prints", async () => {
    const pdf = text(await renderPayslipPdf(SAMPLE_PAYSLIP, { compress: false }));
    expect(pdf).toMatch(/\/FontFile2/); // an embedded TrueType font, not a built-in one
    expect(pdf.toLowerCase()).toContain("<20b9>"); // its ToUnicode map has the rupee glyph
    expect(pdf).not.toMatch(/\/BaseFont \/Helvetica/);
  });

  it("still fits one page with additions, LOP and no leave balance", async () => {
    const pdf = await renderPayslipPdf({ ...SAMPLE_PAYSLIP, additions: 1500, breakdown: null, designation: null, pan: null });
    expect(pageCount(pdf)).toBe(1);
  });

  it("titles a draft as DRAFT", async () => {
    const draft = text(await renderPayslipPdf({ ...SAMPLE_PAYSLIP, draft: true }, { compress: false }));
    const final = text(await renderPayslipPdf(SAMPLE_PAYSLIP, { compress: false }));
    // The document title (pdfkit writes it as an indirect string object, parentheses escaped).
    expect(draft).toContain("(Payslip DG001 December 2026 \\(DRAFT\\))");
    expect(final).toContain("(Payslip DG001 December 2026)");
    expect(final).not.toContain("DRAFT");
  });

  describe("net pay in words fits the net-pay box", () => {
    for (const net of [177777.77, 7777777.77]) {
      it(`wraps ₹${net} onto lines no wider than the box`, async () => {
        const { lines, widths } = measureNetPayWords(net);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        expect(lines.length).toBeLessThanOrEqual(3);
        for (const w of widths) expect(w).toBeLessThanOrEqual(NET_WORDS_WIDTH);
        const pdf = await renderPayslipPdf({ ...SAMPLE_PAYSLIP, netPay: net, draft: true, additions: 1500 });
        expect(pageCount(pdf)).toBe(1);
      });
    }
    it("needs two lines for ₹77,77,777.77", () => {
      expect(measureNetPayWords(7777777.77).lines.length).toBe(2);
    });
  });
});
