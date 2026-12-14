/**
 * Rupee amounts in words, Indian style (crore / lakh / thousand), as printed on
 * a payslip: 55300 → "Rupees Fifty-Five Thousand Three Hundred Only".
 *
 * Pure and dependency-free.
 */

const ONES = [
  "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** 1–99. */
function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  const t = TENS[Math.floor(n / 10)];
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

/** 1–999. */
function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} Hundred`);
  if (rest) parts.push(belowHundred(rest));
  return parts.join(" ");
}

/** A whole number ≥ 1 in Indian grouping. Crores above 99 recurse ("One Hundred Twenty-Five Crore"). */
function wholeInWords(n: number): string {
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${wholeInWords(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(" ");
}

export function rupeesInWords(amount: number): string {
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`Cannot write ${amount} in words.`);
  // toFixed first so binary noise (10.005 * 100 = 1000.4999…) rounds the way the printed figure does.
  const totalPaise = Math.round(Number((amount * 100).toFixed(6)));
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  const rupeeWords = rupees ? wholeInWords(rupees) : "Zero";
  const paiseWords = paise ? ` and ${belowHundred(paise)} Paise` : "";
  return `Rupees ${rupeeWords}${paiseWords} Only`;
}
