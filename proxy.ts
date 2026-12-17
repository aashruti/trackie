import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";

// Roles that grant access to a functional AREA (finance, HR, delivery, admin).
// A user holding none of these — a pure `viewer`, or a brand-new user whose
// role set is still empty — is confined to the universal self-service floor.
const AREA_ROLES = ["super-admin", "sales", "hr", "delivery"];

export default auth((req) => {
  const { nextUrl } = req;
  // Read the role SET, not a scalar `role` — the session carries roles[] now.
  // (An earlier cast to { role?: string } silently read undefined here.)
  const roles = (req.auth?.user as { roles?: string[] } | undefined)?.roles;

  // Unauthenticated → sign in (preserves the previous middleware behaviour).
  const path = nextUrl.pathname;
  // Delivery file endpoints are called with fetch(): a redirect would re-POST
  // the upload to an HTML page, so answer with JSON (still denied here).
  const isDeliveryApi = path.startsWith("/api/delivery/");
  // Payslip PDFs are downloads: a redirect would save the sign-in page as the file.
  const isPayslipApi = path.startsWith("/api/payslips/");

  if (!roles) {
    if (isDeliveryApi || isPayslipApi) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", nextUrl));
  }

  const hasArea = roles.some((r) => AREA_ROLES.includes(r));
  // Self-service floor — universal (spec §2): the team board plus each user's
  // own leave / payslips / attendance. Available even to a role-less/viewer
  // user, who would otherwise be wrongly blocked from /me/leave.
  const selfServe =
    path === "/team" || path.startsWith("/team/") ||
    path === "/me" || path.startsWith("/me/") ||
    // An employee's own payslip PDF; the route itself enforces whose payslip it is.
    isPayslipApi;
  if (!hasArea && isDeliveryApi) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!hasArea && !selfServe) {
    return NextResponse.redirect(new URL("/team", nextUrl));
  }
});

// api/cron/ authenticates itself with CRON_SECRET (the scheduler has no session).
// signature/ stays public: email recipients' mail clients fetch those logos with
// no Trackie session, and a redirect to /login would show as a broken image.
export const config = {
  matcher: ["/((?!api/auth|api/cron/|login|_next/static|_next/image|favicon.ico|icon.svg|signature/).*)"],
};
