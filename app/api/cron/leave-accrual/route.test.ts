import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const job = vi.fn();
vi.mock("@/lib/dal/hr/leave", () => ({ runMonthlyLeaveJob: () => job() }));

import { GET } from "./route";

const req = (auth?: string) =>
  new NextRequest("https://trackie.test/api/cron/leave-accrual", auth ? { headers: { authorization: auth } } : undefined);

describe("GET /api/cron/leave-accrual", () => {
  const saved = process.env.CRON_SECRET;
  beforeEach(() => {
    job.mockReset();
    job.mockResolvedValue({ year: 2027, employees: 17, carryOver: null });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  });

  it("refuses every request when CRON_SECRET is not set (fails closed)", async () => {
    delete process.env.CRON_SECRET;
    expect((await GET(req("Bearer "))).status).toBe(401);
    expect((await GET(req())).status).toBe(401);
    expect(job).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret", async () => {
    process.env.CRON_SECRET = "s3cret";
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    expect((await GET(req("s3cret"))).status).toBe(401);
    expect(job).not.toHaveBeenCalled();
  });

  it("runs the job with the right secret", async () => {
    process.env.CRON_SECRET = "s3cret";
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, year: 2027, employees: 17, carryOver: null });
    expect(job).toHaveBeenCalledOnce();
  });

  it("answers 500 without leaking the error when the job throws", async () => {
    process.env.CRON_SECRET = "s3cret";
    job.mockRejectedValueOnce(new Error("db down: secret detail"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false });
  });
});
