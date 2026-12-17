"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth/config";
import { reviewLeaveRequest, setLeaveBalance, accrueAllToDate, rolloverLeaveYear, summarizeRollover } from "@/lib/dal/hr/leave";
import { notifyLeaveDecision } from "@/lib/email/hr-leave";
import { isUserError } from "@/lib/dal/errors";

async function actor() {
  const session = await auth();
  if (!session?.user) throw new Error("Not authenticated");
  return { id: Number(session.user.id), roles: session.user.roles };
}

export type ActionResult = { ok: true } | { ok: false; error: string };

export async function accrueAllToDateAction(year: number): Promise<ActionResult> {
  try {
    await accrueAllToDate(await actor(), year);
    revalidatePath("/hr/leave");
    return { ok: true };
  } catch (e) {
    console.error("[leave:accrueAll]", e);
    return { ok: false, error: isUserError(e) ? e.message : "Could not accrue leave." };
  }
}

export async function rolloverLeaveYearAction(
  year: number,
): Promise<{ ok: true; employees: number; carried: number; lapsed: number } | { ok: false; error: string }> {
  try {
    const { lines } = await rolloverLeaveYear(await actor(), year);
    revalidatePath("/hr/leave");
    return { ok: true, ...summarizeRollover(lines) };
  } catch (e) {
    console.error("[leave:rollover]", e);
    return { ok: false, error: isUserError(e) ? e.message : "Could not carry leave over." };
  }
}

export async function setLeaveBalanceAction(
  employeeId: number,
  leaveTypeId: number,
  year: number,
  values: { entitlement: number; carriedForward: number; accrued: number; used: number; unpaidTaken: number },
): Promise<ActionResult> {
  try {
    await setLeaveBalance(await actor(), employeeId, leaveTypeId, year, values);
    revalidatePath("/hr/leave");
    return { ok: true };
  } catch (e) {
    console.error("[leave:setBalance]", e);
    return { ok: false, error: isUserError(e) ? e.message : "Could not save the balance." };
  }
}

export async function reviewLeaveAction(
  requestId: number,
  decision: "approved" | "rejected",
  note: string | null,
): Promise<ActionResult> {
  let info;
  try {
    info = await reviewLeaveRequest(await actor(), requestId, decision, note);
  } catch (e) {
    // Return (don't throw) so the message survives to the client in production
    // (Next redacts thrown server-action errors). These are HR-facing validation
    // messages (insufficient balance, already reviewed, not authorized).
    console.error("[leave:review]", e);
    return { ok: false, error: isUserError(e) ? e.message : "Could not process this request." };
  }
  // Employee accounts are created by HR/Admin, so a pending verification click
  // must not suppress a real approval/rejection notification.
  try {
    await notifyLeaveDecision(info.employeeEmail, {
      employeeName: info.employeeName,
      leaveTypeName: info.leaveTypeName,
      startDate: info.startDate,
      endDate: info.endDate,
      days: info.days,
      decision: info.decision,
      note,
    });
  } catch (e) {
    console.error("[leave:notify] failed to notify employee of decision:", e instanceof Error ? e.message : e);
  }
  revalidatePath("/hr/leave");
  return { ok: true };
}
