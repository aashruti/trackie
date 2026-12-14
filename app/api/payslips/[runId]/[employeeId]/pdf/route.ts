import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth/config";
import { getPayslipForPdf } from "@/lib/dal/hr/payslip-pdf";
import { payslipFileName } from "@/lib/hr/payslip-pdf/model";
import { renderPayslipPdf } from "@/lib/hr/payslip-pdf/render";

export const runtime = "nodejs";

const id = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);

// One payslip as an A4 PDF. Who may read which payslip is decided inside
// `getPayslipForPdf`: an employee only their own finalized slip, HR any line.
// A refusal reads as 404 so it never confirms that a payslip exists.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ runId: string; employeeId: string }> },
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const p = await params;
  const runId = id(p.runId);
  const employeeId = id(p.employeeId);
  if (!(runId > 0) || !(employeeId > 0)) return NextResponse.json({ error: "not found" }, { status: 404 });

  const slip = await getPayslipForPdf({ id: Number(session.user.id), roles: session.user.roles }, runId, employeeId);
  if (!slip) return NextResponse.json({ error: "not found" }, { status: 404 });

  const pdf = await renderPayslipPdf(slip);
  return new NextResponse(pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.length),
      "Content-Disposition": `attachment; filename="${payslipFileName(slip)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
