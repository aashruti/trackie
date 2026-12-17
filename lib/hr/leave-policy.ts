// Leave policy constants and pure rules, importable from client components
// (lib/dal/hr/leave.ts is server-only).

/** Most unused leave that carries into the next year; the rest lapses. */
export const LEAVE_CARRY_FORWARD_CAP = 5;

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Days carried into next year from a closing balance: never negative, never above the cap. */
export function carryForwardFrom(closing: number, cap: number = LEAVE_CARRY_FORWARD_CAP): number {
  return Math.min(cap, Math.max(0, round2(closing)));
}
