import "server-only";

import { readFileSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { COMPANY_NAME, DEFAULT_ADDRESS } from "@/lib/signature/render";
import { MONTHS_LONG } from "@/lib/hr/payroll-cycle";
import { rupeesInWords } from "@/lib/hr/amount-in-words";
import { formatInr, payslipTotals, type PayslipPdfData } from "./model";

// One A4 page per payslip, drawn with absolute positions (nothing flows onto a
// second page). Geist is embedded because the PDF built-in fonts have no ₹ glyph.
// Files are read from the project root; next.config.ts traces them into the
// route's serverless bundle.

const FONT_DIR = path.join(process.cwd(), "lib/hr/payslip-pdf/fonts");
const REGULAR = path.join(FONT_DIR, "Geist-Regular.ttf");
const SEMIBOLD = path.join(FONT_DIR, "Geist-SemiBold.ttf");
const LOGO = path.join(process.cwd(), "public/signature/datagami-logo.png");

let assets: { regular: Buffer; semibold: Buffer; logo: Buffer } | null = null;
function loadAssets() {
  assets ??= { regular: readFileSync(REGULAR), semibold: readFileSync(SEMIBOLD), logo: readFileSync(LOGO) };
  return assets;
}

const PAGE_W = 595.28; // A4 in points
const M = 40;
const CW = PAGE_W - 2 * M;
const HALF = CW / 2;
const PAD = 12;

const C = {
  text: "#111827",
  muted: "#6B7280",
  border: "#D1D5DB",
  band: "#F3F4F6",
  accent: "#0F2540",
  negative: "#B91C1C",
  draft: "#DC2626",
};

/** Width available to the amount in words inside the net-pay box. */
export const NET_WORDS_WIDTH = CW - 2 * PAD;
const WORDS_SIZE = 9.5;
const WORDS_LINE = 13;

const iso = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const days = (n: number) => String(n);

type Doc = PDFKit.PDFDocument;

export async function renderPayslipPdf(s: PayslipPdfData, opts: { compress?: boolean } = {}): Promise<Uint8Array<ArrayBuffer>> {
  const { regular, semibold, logo } = loadAssets();
  const monthName = `${MONTHS_LONG[s.month - 1]} ${s.year}`;
  const doc = new PDFDocument({
    size: "A4",
    margin: 0, // layout is absolute; a zero margin also stops pdfkit adding pages
    font: REGULAR, // never load a built-in (AFM) font
    compress: opts.compress ?? true,
    info: {
      Title: `Payslip ${s.employeeCode} ${monthName}${s.draft ? " (DRAFT)" : ""}`,
      Author: COMPANY_NAME,
      Subject: `Pay slip for ${monthName}`,
    },
  });
  doc.registerFont("regular", regular);
  doc.registerFont("semibold", semibold);

  const chunks: Buffer[] = [];
  const done = new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
  });

  // ---- Letterhead
  doc.image(logo, M, M, { height: 40 });
  doc.font("semibold").fontSize(12).fillColor(C.accent).text(COMPANY_NAME, M, M + 2, { width: CW, align: "right", lineBreak: false });
  doc.font("regular").fontSize(8.5).fillColor(C.muted);
  DEFAULT_ADDRESS.split("\n").forEach((line, i) => doc.text(line, M, M + 19 + i * 11, { width: CW, align: "right", lineBreak: false }));
  hline(doc, M + 52, C.accent, 1);

  // ---- Title
  let y = M + 66;
  doc.font("semibold").fontSize(16).fillColor(C.text).text(`Pay Slip for ${monthName}`, M, y, { width: CW, align: "center", lineBreak: false });
  y += 22;
  doc.font("regular").fontSize(9).fillColor(C.muted)
    .text(`Salary period ${iso(s.cycleStart)} to ${iso(s.cycleEnd)}`, M, y, { width: CW, align: "center", lineBreak: false });
  y += 14;
  if (s.draft) {
    doc.font("semibold").fontSize(9).fillColor(C.draft)
      .text("DRAFT: this payroll run is not finalized, and its figures may change.", M, y, { width: CW, align: "center", lineBreak: false });
    y += 14;
  }
  y += 8;

  // ---- Employee and attendance details
  const employee: [string, string][] = [
    ["Name", s.employeeName],
    ["Employee code", s.employeeCode],
    ["Designation", s.designation ?? "—"],
    ["Date of joining", s.dateOfJoining ? iso(s.dateOfJoining) : "—"],
    ["PAN", s.pan ?? "—"],
  ];
  const attendance: [string, string, string?][] = [
    ["Payable days", `${days(s.daysWorked)} / 30`],
    ["Present days", days(s.presentDays)],
    ["Paid leave days", days(s.paidLeaveDays)],
    ["Loss of pay days", days(s.lopDays), s.lopDays ? C.negative : undefined],
  ];
  const ROW = 16;
  const detailsH = 22 + Math.max(employee.length, attendance.length) * ROW + 8;
  box(doc, M, y, CW, detailsH);
  vline(doc, M + HALF, y, y + detailsH);
  band(doc, M, y, HALF, "Employee details");
  band(doc, M + HALF, y, HALF, "Attendance details");
  employee.forEach(([k, v], i) => detail(doc, M, y + 28 + i * ROW, k, v));
  attendance.forEach(([k, v, tone], i) => detail(doc, M + HALF, y + 28 + i * ROW, k, v, tone));
  y += detailsH + 14;

  // ---- Earnings and deductions
  const { earnings, deductions } = payslipTotals(s);
  const earningRows: [string, number][] = [
    ["Basic (40% of Gross)", s.basic],
    ["HRA (40% of Basic)", s.hra],
    ["Other Allowance (remainder)", s.otherAllowance],
    ...(s.additions ? [["Additions", s.additions] as [string, number]] : []),
  ];
  const deductionRows: [string, number][] = [
    ["Insurance", s.insurance],
    ["Professional Tax", s.professionalTax],
    ["Tax Deduction", s.tds],
    ...(s.lopAmount ? [["Loss of Pay", s.lopAmount] as [string, number]] : []),
  ];
  const AMT_ROW = 18;
  const rows = Math.max(earningRows.length, deductionRows.length);
  const tableH = 22 + 6 + rows * AMT_ROW + 8 + 24;
  box(doc, M, y, CW, tableH);
  vline(doc, M + HALF, y, y + tableH);
  amountTable(doc, M, y, earningRows, rows, "Earnings", "Total earnings", earnings, tableH);
  amountTable(doc, M + HALF, y, deductionRows, rows, "Deductions", "Total deductions", deductions, tableH);
  y += tableH + 14;

  // ---- Leave balance for the payroll month (only when the run recorded it)
  const leave = s.breakdown?.leave;
  if (leave) {
    const h = 22 + 40;
    box(doc, M, y, CW, h);
    band(doc, M, y, CW, "Leave balance (earned leave, days)");
    const cells: [string, number][] = [
      ["Opening balance", leave.opening],
      ["Accrued this month", leave.accrued],
      ["Taken this month", leave.absences],
      ["Closing balance", leave.closing],
    ];
    const w = CW / cells.length;
    cells.forEach(([k, v], i) => {
      const x = M + i * w;
      if (i) vline(doc, x, y + 22, y + h);
      doc.font("regular").fontSize(8).fillColor(C.muted).text(k.toUpperCase(), x + PAD, y + 30, { width: w - 2 * PAD, lineBreak: false, characterSpacing: 0.4 });
      doc.font("semibold").fontSize(12).fillColor(C.text).text(days(v), x + PAD, y + 42, { width: w - 2 * PAD, lineBreak: false });
    });
    y += h + 14;
  }

  // ---- Net pay (the amount in words wraps under its label; paise can make it long)
  const words = wrapWords(doc, rupeesInWords(s.netPay));
  const netH = 68 + words.length * WORDS_LINE + 10;
  doc.rect(M, y, CW, netH).fillAndStroke(C.band, C.border);
  doc.font("regular").fontSize(8).fillColor(C.muted).text("EARNED AFTER LOP", M + PAD, y + 12, { characterSpacing: 0.6, lineBreak: false });
  doc.font("semibold").fontSize(11).fillColor(C.text).text(formatInr(s.earnedGross), M + PAD, y + 24, { lineBreak: false });
  doc.font("regular").fontSize(8).fillColor(C.muted).text("NET PAY", M, y + 12, { width: CW - PAD, align: "right", characterSpacing: 0.6, lineBreak: false });
  doc.font("semibold").fontSize(18).fillColor(C.accent).text(formatInr(s.netPay), M, y + 22, { width: CW - PAD, align: "right", lineBreak: false });
  doc.moveTo(M + PAD, y + 48).lineTo(M + CW - PAD, y + 48).lineWidth(0.5).strokeColor(C.border).stroke();
  doc.font("regular").fontSize(8).fillColor(C.muted).text("NET PAY IN WORDS", M + PAD, y + 56, { characterSpacing: 0.6, lineBreak: false });
  doc.font("semibold").fontSize(WORDS_SIZE).fillColor(C.text);
  words.forEach((line, i) => doc.text(line, M + PAD, y + 68 + i * WORDS_LINE, { width: NET_WORDS_WIDTH, lineBreak: false }));
  y += netH + 18;

  doc.font("regular").fontSize(8.5).fillColor(C.muted)
    .text("This is a computer-generated payslip and does not require a signature.", M, y, { width: CW, align: "center", lineBreak: false });

  // Drawn last so the shaded bands can't hide it.
  if (s.draft) watermark(doc);

  doc.end();
  return done;
}

/** Greedy word wrap at NET_WORDS_WIDTH in the words' font (pdfkit's own wrap needs a flowing layout). */
function wrapWords(doc: Doc, text: string): string[] {
  doc.font("semibold").fontSize(WORDS_SIZE);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && doc.widthOfString(next) > NET_WORDS_WIDTH) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** The lines the amount in words is drawn on, with their widths (for tests). */
export function measureNetPayWords(netPay: number): { lines: string[]; widths: number[] } {
  const doc = new PDFDocument({ size: "A4", margin: 0, font: REGULAR });
  doc.registerFont("semibold", loadAssets().semibold);
  const lines = wrapWords(doc, rupeesInWords(netPay));
  doc.font("semibold").fontSize(WORDS_SIZE);
  return { lines, widths: lines.map((l) => doc.widthOfString(l)) };
}

function watermark(doc: Doc) {
  doc.save();
  doc.rotate(-35, { origin: [PAGE_W / 2, 421] });
  doc.font("semibold").fontSize(110).fillColor(C.draft).fillOpacity(0.08)
    .text("DRAFT", 0, 360, { width: PAGE_W, align: "center", lineBreak: false });
  doc.restore();
  doc.fillOpacity(1);
}

function hline(doc: Doc, y: number, color: string, width = 0.75) {
  doc.moveTo(M, y).lineTo(M + CW, y).lineWidth(width).strokeColor(color).stroke();
}
function vline(doc: Doc, x: number, y1: number, y2: number) {
  doc.moveTo(x, y1).lineTo(x, y2).lineWidth(0.75).strokeColor(C.border).stroke();
}
function box(doc: Doc, x: number, y: number, w: number, h: number) {
  doc.rect(x, y, w, h).lineWidth(0.75).strokeColor(C.border).stroke();
}
function band(doc: Doc, x: number, y: number, w: number, title: string) {
  doc.rect(x, y, w, 22).fill(C.band);
  doc.moveTo(x, y + 22).lineTo(x + w, y + 22).lineWidth(0.75).strokeColor(C.border).stroke();
  doc.font("semibold").fontSize(8.5).fillColor(C.text).text(title.toUpperCase(), x + PAD, y + 7, { characterSpacing: 0.6, lineBreak: false });
}
function detail(doc: Doc, x: number, y: number, label: string, value: string, tone?: string) {
  const LABEL_W = 95;
  const width = HALF - 2 * PAD - LABEL_W;
  doc.font("regular").fontSize(9.5).fillColor(C.muted).text(label, x + PAD, y, { width: LABEL_W, lineBreak: false });
  // A long name or designation shrinks to fit before it is cut short.
  let size = 9.5;
  doc.font("semibold").fontSize(size);
  while (size > 7 && doc.widthOfString(value) > width) doc.fontSize((size -= 0.5));
  doc.fillColor(tone ?? C.text).text(value, x + PAD + LABEL_W, y + (9.5 - size) / 2, { width, height: size + 3, ellipsis: true });
}
function amountTable(
  doc: Doc, x: number, y: number, rows: [string, number][], slots: number,
  title: string, totalLabel: string, total: number, height: number,
) {
  band(doc, x, y, HALF, title);
  const inner = HALF - 2 * PAD;
  rows.forEach(([label, value], i) => {
    const ry = y + 22 + 8 + i * 18;
    doc.font("regular").fontSize(9.5).fillColor(C.muted).text(label, x + PAD, ry, { width: inner, lineBreak: false });
    doc.font("regular").fontSize(9.5).fillColor(C.text).text(formatInr(value), x + PAD, ry, { width: inner, align: "right", lineBreak: false });
  });
  // Totals sit on one line across both tables, however many rows each has.
  const ty = y + 22 + 6 + slots * 18 + 8;
  doc.moveTo(x, ty).lineTo(x + HALF, ty).lineWidth(0.75).strokeColor(C.border).stroke();
  doc.font("semibold").fontSize(10).fillColor(C.text).text(totalLabel, x + PAD, ty + (height - (ty - y)) / 2 - 5, { width: inner, lineBreak: false });
  doc.font("semibold").fontSize(10).fillColor(C.text).text(formatInr(total), x + PAD, ty + (height - (ty - y)) / 2 - 5, { width: inner, align: "right", lineBreak: false });
}
