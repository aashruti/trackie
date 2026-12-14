import { beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_PAYSLIP } from "./fixture";

const session = vi.hoisted(() => ({ current: null as null | { user: { id: string; roles: string[] } } }));
const loader = vi.hoisted(() => ({ getPayslipForPdf: vi.fn() }));

vi.mock("@/lib/auth/config", () => ({ auth: async () => session.current }));
vi.mock("@/lib/dal/hr/payslip-pdf", () => loader);

import { GET } from "@/app/api/payslips/[runId]/[employeeId]/pdf/route";

const call = (runId: string, employeeId: string) =>
  GET(new Request(`http://localhost/api/payslips/${runId}/${employeeId}/pdf`) as never, {
    params: Promise.resolve({ runId, employeeId }),
  });

describe("GET /api/payslips/[runId]/[employeeId]/pdf", () => {
  beforeEach(() => {
    session.current = { user: { id: "7", roles: [] } };
    loader.getPayslipForPdf.mockReset();
  });

  it("is 401 without a session, and never loads a payslip", async () => {
    session.current = null;
    const res = await call("1", "1");
    expect(res.status).toBe(401);
    expect(loader.getPayslipForPdf).not.toHaveBeenCalled();
  });

  it("is 404 when the payslip is missing or not the user's", async () => {
    loader.getPayslipForPdf.mockResolvedValue(null);
    const res = await call("1", "2");
    expect(res.status).toBe(404);
    expect(loader.getPayslipForPdf).toHaveBeenCalledWith({ id: 7, roles: [] }, 1, 2);
  });

  it("is 404 for malformed ids", async () => {
    expect((await call("abc", "1")).status).toBe(404);
    expect((await call("1", "-3")).status).toBe(404);
    expect(loader.getPayslipForPdf).not.toHaveBeenCalled();
  });

  it("is 404 for ids past the Postgres integer range", async () => {
    expect((await call("2147483648", "1")).status).toBe(404);
    expect((await call("1", "99999999999999999999")).status).toBe(404);
    expect(loader.getPayslipForPdf).not.toHaveBeenCalled();
  });

  it("logs a failure and answers 404, never a 500 the browser would save", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    loader.getPayslipForPdf.mockRejectedValue(new Error("db down"));
    const res = await call("2147483647", "1");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("streams the PDF as a private attachment", async () => {
    loader.getPayslipForPdf.mockResolvedValue(SAMPLE_PAYSLIP);
    const res = await call("1", "1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Payslip-DG001-2026-12.pdf"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
  });

  it("names a draft's file as a draft", async () => {
    loader.getPayslipForPdf.mockResolvedValue({ ...SAMPLE_PAYSLIP, draft: true });
    const res = await call("1", "1");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Payslip-DG001-2026-12-DRAFT.pdf"');
  });
});
