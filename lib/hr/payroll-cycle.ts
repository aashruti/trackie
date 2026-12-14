/**
 * Datagami's payroll month.
 *
 * Payroll runs on a 26th → 25th cycle, the same window the biometric device's
 * "Basic Work Duration Report" covers. A cycle is named by the month it ENDS in:
 * "December 2026" = 26 Nov 2026 → 25 Dec 2026. The 25th is the last day of its
 * cycle; the 26th opens the next one. January's cycle starts on 26 December of
 * the previous year.
 *
 * Pure and dependency-free so server DAL code and client components share one
 * definition. (`hr_settings.cycle_start_day` mirrors this default but is not
 * read: a cycle that could change mid-year would re-bucket finalized months.)
 */

export const PAYROLL_CYCLE_START_DAY = 26;

export type PayrollMonth = { year: number; month: number };

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** The inclusive [start, end] dates (ISO) of payroll month `month` of `year`, plus every date in it. */
export function payrollCycle(year: number, month: number): { start: string; end: string; dates: string[] } {
  const startMs = Date.UTC(year, month - 2, PAYROLL_CYCLE_START_DAY);
  const endMs = Date.UTC(year, month - 1, PAYROLL_CYCLE_START_DAY - 1);
  const dates: string[] = [];
  for (let t = startMs; t <= endMs; t += 86_400_000) dates.push(isoOf(t));
  return { start: dates[0], end: dates[dates.length - 1], dates };
}

/** The payroll month an ISO date (YYYY-MM-DD) falls in. */
export function payrollMonthOf(iso: string): PayrollMonth {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  if (d < PAYROLL_CYCLE_START_DAY) return { year: y, month: m };
  return m === 12 ? { year: y + 1, month: 1 } : { year: y, month: m + 1 };
}

/** Today's date in India (IST, UTC+5:30), as ISO. The server runs in UTC. */
export function todayIst(now: Date = new Date()): string {
  return isoOf(now.getTime() + 330 * 60_000);
}

/** The payroll month containing today (Indian date). */
export function currentPayrollMonth(now: Date = new Date()): PayrollMonth {
  return payrollMonthOf(todayIst(now));
}

export function shiftPayrollMonth(p: PayrollMonth, delta: number): PayrollMonth {
  const idx = p.year * 12 + (p.month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

export function comparePayrollMonth(a: PayrollMonth, b: PayrollMonth): number {
  return a.year !== b.year ? a.year - b.year : a.month - b.month;
}

/** `?month=YYYY-MM` → payroll month, or `fallback` when missing/invalid. */
export function parsePayrollMonthParam(param: string | undefined | null, fallback: PayrollMonth): PayrollMonth {
  if (param && /^\d{4}-(0[1-9]|1[0-2])$/.test(param)) return { year: Number(param.slice(0, 4)), month: Number(param.slice(5, 7)) };
  return fallback;
}

/** "December 2026" */
export function payrollMonthLabel(year: number, month: number): string {
  return `${MONTHS_LONG[month - 1]} ${year}`;
}

/** "26 Nov – 25 Dec 2026", or "26 Dec 2026 – 25 Jan 2027" across a year end. */
export function formatCycleRange(year: number, month: number): string {
  const { start, end } = payrollCycle(year, month);
  const part = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS_SHORT[Number(iso.slice(5, 7)) - 1]}`;
  const sy = start.slice(0, 4);
  const ey = end.slice(0, 4);
  return sy === ey ? `${part(start)} – ${part(end)} ${ey}` : `${part(start)} ${sy} – ${part(end)} ${ey}`;
}

/** Day label inside a cycle grid: the first column and every 1st carry the month
 *  ("26 Nov", "1 Dec") so the month change mid-cycle is visible; others are "27". */
export function cycleDayLabel(iso: string, index: number): string {
  const d = Number(iso.slice(8, 10));
  return index === 0 || d === 1 ? `${d} ${MONTHS_SHORT[Number(iso.slice(5, 7)) - 1]}` : String(d);
}
