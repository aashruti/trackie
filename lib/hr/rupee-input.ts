/**
 * Parse a rupee amount typed into an HR form. Accepts "65000", "65,000",
 * "₹ 65,000.50" and Indian grouping ("6,50,000"). Blank → 0. Anything else →
 * null, so the form can refuse it instead of silently saving ₹0.
 */
export function parseRupees(raw: string): number | null {
  const s = raw.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (s === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}
