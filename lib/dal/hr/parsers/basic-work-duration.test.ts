import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseBasicWorkDurationReport } from "./basic-work-duration";

// Build a minimal device report. `shift` = extra leading columns (August's
// export has the day grid and the code one column further right).
function report(shift: number): Buffer {
  const pad = (row: unknown[]) => [row[0], ...Array(shift).fill(null), ...row.slice(1)];
  const block = (code: number | string, name: string, status: string[], ins: (string | null)[]) => [
    pad(["Emp. Code:", null, code, null, null, "Emp. Name:", null, name]),
    pad(["Status", ...status.slice(0, 2), null, ...status.slice(2)]),
    pad(["InTime", ...ins.slice(0, 2), null, ...ins.slice(2)]),
    pad(["OutTime", null, null, null, null, null]),
    pad(["Total", "8:00", "8:00", null, "8:00", "0:00"]),
    [],
  ];
  const aoa = [
    pad([46322, null, null, 46327]), // anchors: 2026-10-01, 2026-11-01 (only row 0 positions matter loosely)
    pad(["Days", "30 F", "31 St", null, "1 S", "2 M"]),
    [],
    ...block(1, "Samil", ["P", "WO", "P", "A"], ["10:20", null, "09:41", "Leave"]),
    ...block(2, "Farzana", ["P", "P", "WOP", "A"], ["09:37", "WFH", "10:00", null]),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "BasicWorkDurationReport");
  return XLSX.write(wb, { type: "buffer", bookType: "xls" });
}

describe("parseBasicWorkDurationReport — export layouts", () => {
  for (const [label, shift] of [["standard (Sep–Nov)", 0], ["shifted by one column (Aug)", 1]] as const) {
    it(`reads each employee's own code: ${label}`, () => {
      const r = parseBasicWorkDurationReport(report(shift));
      expect([...new Set(r.days.map((d) => d.code))]).toEqual(["1", "2"]);
      expect([...new Set(r.days.map((d) => d.name))]).toEqual(["Samil", "Farzana"]);
      expect(r.days.filter((d) => d.code === "1").map((d) => d.date)).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
      expect(r.days.find((d) => d.code === "1" && d.date === "2026-11-02")?.annotation).toBe("Leave");
    });
  }
});
