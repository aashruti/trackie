import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/config", () => ({ auth: (handler: unknown) => handler }));

import proxy from "@/proxy";

type Handler = (req: { nextUrl: URL; auth: { user: { roles: string[] } } | null }) => Response | undefined;
const run = (path: string, roles: string[] | null) =>
  (proxy as unknown as Handler)({ nextUrl: new URL(`http://localhost${path}`), auth: roles ? { user: { roles } } : null });

const PDF = "/api/payslips/12/34/pdf";

describe("proxy — payslip PDF route", () => {
  it("answers 401 to a signed-out request instead of redirecting to the sign-in page", async () => {
    const res = run(PDF, null);
    expect(res?.status).toBe(401);
  });

  it("lets a signed-in employee with no area role through (the route checks ownership)", () => {
    expect(run(PDF, [])).toBeUndefined();
    expect(run(PDF, ["viewer"])).toBeUndefined();
    expect(run(PDF, ["hr"])).toBeUndefined();
  });

  it("does not widen the self-service floor to other API routes", () => {
    expect(run("/api/search", ["viewer"])?.status).toBe(307);
    expect(run("/api/payslips-other", ["viewer"])?.status).toBe(307);
  });
});
