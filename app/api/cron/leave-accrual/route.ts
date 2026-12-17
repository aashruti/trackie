import { NextResponse, type NextRequest } from "next/server";
import { isCronRequest } from "@/lib/cron/auth";
import { runMonthlyLeaveJob } from "@/lib/dal/hr/leave";

export const runtime = "nodejs";
export const preferredRegion = "sin1";
// Never cache: every call must run the job.
export const dynamic = "force-dynamic";

// Monthly leave job, scheduled in vercel.json for the 1st of each month. On 1 January
// it first carries last year over (up to 5 days; the rest lapses), then it sets each
// active employee's accrued leave to months-so-far × entitlement ÷ 12. Safe to re-run.
export async function GET(req: NextRequest) {
  if (!isCronRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const result = await runMonthlyLeaveJob();
    console.info("[cron:leave-accrual]", JSON.stringify(result));
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("[cron:leave-accrual] failed", e);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
