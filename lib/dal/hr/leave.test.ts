import { describe, it, expect, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users, userRoles, employeeProfiles, leaveBalances, leaveRequests, leaveTypes } from "@/lib/db/schema";
import {
  cancelMyLeaveRequest,
  getOrCreateEmployeeForUser,
  hrRecipientEmails,
  monthsAccruedToDate,
  rolloverLeaveYear,
  runMonthlyLeaveJob,
  carryOverTargetYear,
} from "./leave";

/** Pro-rata accrual months for Earned leave (1.5/mo), given date-of-joining. */
describe("monthsAccruedToDate — pro-rata for mid-year joiners", () => {
  it("no DOJ / joined a prior year → full months elapsed", () => {
    expect(monthsAccruedToDate(null, 2026, 7)).toBe(7); // Jan–Jul
    expect(monthsAccruedToDate("2025-01-07", 2026, 7)).toBe(7);
    expect(monthsAccruedToDate("2023-12-01", 2026, 6)).toBe(6);
  });

  it("joined mid-year → accrues from the join month (inclusive)", () => {
    expect(monthsAccruedToDate("2026-05-26", 2026, 7)).toBe(3); // May, Jun, Jul → 3 mo → ×1.5 = 4.5 (Abhishek)
    expect(monthsAccruedToDate("2026-01-05", 2026, 3)).toBe(3); // Jan–Mar
    expect(monthsAccruedToDate("2026-05-26", 2026, 12)).toBe(8); // May–Dec
  });

  it("joined this month → 1 month", () => {
    expect(monthsAccruedToDate("2026-07-15", 2026, 7)).toBe(1);
  });

  it("joined after the leave year → 0", () => {
    expect(monthsAccruedToDate("2027-01-01", 2026, 7)).toBe(0);
    expect(monthsAccruedToDate("2026-08-01", 2026, 7)).toBe(0); // joins next month
  });

  it("caps at 12 months", () => {
    expect(monthsAccruedToDate("2020-01-01", 2026, 12)).toBe(12);
    expect(monthsAccruedToDate(null, 2026, 12)).toBe(12);
  });
});

describe("getOrCreateEmployeeForUser — everyone can reach leave self-service", () => {
  const RUN = String(Date.now()).slice(-7);
  const created: number[] = [];

  async function throwawayUser(suffix: string): Promise<number> {
    const [u] = await db
      .insert(users)
      .values({ name: `Leave Test ${suffix}`, email: `leave-${suffix}-${RUN}@test.local`, passwordHash: "x", role: "viewer" })
      .returning({ id: users.id });
    created.push(u.id);
    return u.id;
  }

  it("provisions a minimal active profile for a user who has none, and is idempotent", async () => {
    const uid = await throwawayUser("none");
    const first = await getOrCreateEmployeeForUser(uid);
    expect(first).not.toBeNull();
    expect(first!.employeeCode).toBe(`U${uid}`);

    // Idempotent: a second call returns the same profile, never a duplicate.
    const second = await getOrCreateEmployeeForUser(uid);
    expect(second!.employeeId).toBe(first!.employeeId);
    const rows = await db.select({ id: employeeProfiles.id }).from(employeeProfiles).where(eq(employeeProfiles.userId, uid));
    expect(rows.length).toBe(1);

    // Self-service provisioning: the audit trigger reads created_by/updated_by
    // off the row — the requesting user is their own actor here.
    const [profile] = await db.select().from(employeeProfiles).where(eq(employeeProfiles.userId, uid));
    expect(profile.createdBy).toBe(uid);
    expect(profile.updatedBy).toBe(uid);
  });

  it("returns null and provisions NOTHING for a deactivated (inactive) employee", async () => {
    const uid = await throwawayUser("inactive");
    await db.insert(employeeProfiles).values({ userId: uid, employeeCode: `X${uid}`, status: "inactive" });
    const res = await getOrCreateEmployeeForUser(uid);
    expect(res).toBeNull(); // deactivated employees stay out — the redirect fires
    const rows = await db.select({ id: employeeProfiles.id }).from(employeeProfiles).where(eq(employeeProfiles.userId, uid));
    expect(rows.length).toBe(1); // no second profile created
  });

  it("returns an existing active profile unchanged", async () => {
    const uid = await throwawayUser("active");
    const [p] = await db.insert(employeeProfiles).values({ userId: uid, employeeCode: `A${uid}` }).returning({ id: employeeProfiles.id });
    const res = await getOrCreateEmployeeForUser(uid);
    expect(res!.employeeId).toBe(p.id);
    expect(res!.employeeCode).toBe(`A${uid}`); // not overwritten with U<id>
  });

  afterAll(async () => {
    // Delete each throwaway's employee_profiles row FIRST, while the user still
    // exists: self-provisioned profiles now stamp updated_by = the user's own
    // id, and the DELETE audit trigger needs that actor row present to satisfy
    // audit_log's actor_id FK. Deleting the user first would cascade-delete the
    // profile in the same statement the actor row disappears in, and the FK
    // check (which sees the transaction's own uncommitted delete) would fail.
    for (const id of created) await db.delete(employeeProfiles).where(eq(employeeProfiles.userId, id));
    for (const id of created) await db.delete(users).where(eq(users.id, id));
  });
});

describe("hrRecipientEmails — explicit HR role only, with Dhaval in CC", () => {
  const RUN = String(Date.now()).slice(-7);
  const userIds: number[] = [];
  const hrEmail = `unverified-hr-${RUN}@test.local`;
  const superEmail = `super-only-${RUN}@test.local`;

  it("puts an unverified HR user in To, excludes super-admin-only users, and CCs Dhaval", async () => {
    const [hrUser] = await db
      .insert(users)
      .values({
        name: "Unverified HR Notification Test",
        email: hrEmail,
        passwordHash: "x",
        role: "hr",
        emailVerifiedAt: null,
      })
      .returning({ id: users.id });
    const [superUser] = await db
      .insert(users)
      .values({
        name: "Super Admin Notification Test",
        email: superEmail,
        passwordHash: "x",
        role: "super-admin",
      })
      .returning({ id: users.id });
    userIds.push(hrUser.id, superUser.id);
    await db.insert(userRoles).values([
      { userId: hrUser.id, role: "hr" },
      { userId: superUser.id, role: "super-admin" },
    ]);

    const recipients = await hrRecipientEmails();
    expect(recipients.to).toContain(hrEmail);
    expect(recipients.to).not.toContain(superEmail);
    expect(recipients.cc).toEqual(["dhaval@datagami.in"]);
  });

  afterAll(async () => {
    for (const userId of userIds) {
      await db.delete(userRoles).where(eq(userRoles.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });
});

describe("cancelMyLeaveRequest — pending self-service cancellation", () => {
  const RUN = String(Date.now()).slice(-7);
  let userId = 0;
  let employeeId = 0;
  let requestId = 0;
  const actor = { id: 0, roles: ["viewer" as const] };

  it("cancels the employee's pending request and refuses a second cancellation", async () => {
    const [user] = await db
      .insert(users)
      .values({
        name: "Leave Cancellation Test",
        email: `leave-cancel-${RUN}@test.local`,
        passwordHash: "x",
        role: "viewer",
      })
      .returning({ id: users.id });
    userId = user.id;
    actor.id = userId;
    const [employee] = await db
      .insert(employeeProfiles)
      .values({ userId, employeeCode: `LC${RUN}` })
      .returning({ id: employeeProfiles.id });
    employeeId = employee.id;
    const [type] = await db.select({ id: leaveTypes.id }).from(leaveTypes).limit(1);
    const [request] = await db
      .insert(leaveRequests)
      .values({
        employeeId,
        leaveTypeId: type.id,
        startDate: "2098-01-05",
        endDate: "2098-01-05",
        days: "1",
        reason: "Cancellation regression test",
        createdBy: userId,
        updatedBy: userId,
      })
      .returning({ id: leaveRequests.id });
    requestId = request.id;

    await cancelMyLeaveRequest(actor, requestId);
    const [cancelled] = await db
      .select({ status: leaveRequests.status })
      .from(leaveRequests)
      .where(eq(leaveRequests.id, requestId));
    expect(cancelled.status).toBe("cancelled");
    await expect(cancelMyLeaveRequest(actor, requestId)).rejects.toThrow(/only a pending/i);
  });

  afterAll(async () => {
    if (requestId) await db.delete(leaveRequests).where(eq(leaveRequests.id, requestId));
    if (employeeId) await db.delete(employeeProfiles).where(eq(employeeProfiles.id, employeeId));
    if (userId) await db.delete(users).where(eq(users.id, userId));
  });
});

describe("carryOverTargetYear — by India date", () => {
  it("1 January (IST) → the year just begun", () => {
    expect(carryOverTargetYear(new Date(Date.UTC(2027, 0, 1, 0, 30)))).toBe(2027); // 06:00 IST
    expect(carryOverTargetYear(new Date(Date.UTC(2026, 11, 31, 19, 0)))).toBe(2027); // 00:30 IST on 1 Jan
  });
  it("December (IST) → next year", () => {
    expect(carryOverTargetYear(new Date(Date.UTC(2026, 11, 31, 12, 0)))).toBe(2027);
  });
});

describe("rolloverLeaveYear — closing balance carries up to 5 days, the rest lapses", () => {
  // Far-future years so no real balance rows are touched.
  const FROM = 2098;
  const TO = 2099;
  const RUN = String(Date.now()).slice(-7);
  const userIds: number[] = [];
  const empIds: number[] = [];

  async function employee(suffix: string, status: "active" | "inactive" = "active"): Promise<number> {
    const [u] = await db
      .insert(users)
      .values({ name: `Rollover ${suffix}`, email: `rollover-${suffix}-${RUN}@test.local`, passwordHash: "x", role: "viewer" })
      .returning({ id: users.id });
    userIds.push(u.id);
    const [e] = await db
      .insert(employeeProfiles)
      .values({ userId: u.id, employeeCode: `R${suffix}${RUN}`, status, dateOfJoining: "2090-01-01" })
      .returning({ id: employeeProfiles.id });
    empIds.push(e.id);
    return e.id;
  }

  it("carries min(5, carried + full-year accrual − used) and keeps overrides", async () => {
    const [el] = await db
      .select()
      .from(leaveTypes)
      .where(and(eq(leaveTypes.active, true), eq(leaveTypes.accrualMode, "monthly")))
      .limit(1);
    expect(el, "local DB needs an active monthly leave type (npm run db:seed-hr)").toBeDefined();
    const ent = Number(el.annualEntitlement);

    const big = await employee("big"); // 3 + ent − 10 → above the cap
    const small = await employee("small"); // override 12/yr: 0 + 12 − 10 = 2
    const over = await employee("over"); // overdrawn → carries 0
    const gone = await employee("gone", "inactive"); // inactive → skipped
    const preset = await employee("preset"); // TO row already exists with an override
    const actor = { id: userIds[0], roles: ["hr" as const] };

    const row = (employeeId: number, year: number, v: Partial<typeof leaveBalances.$inferInsert>) => ({
      employeeId, leaveTypeId: el.id, year, ...v,
    });
    await db.insert(leaveBalances).values([
      row(big, FROM, { carriedForward: "3", accrued: "0", used: "10" }), // stored accrued is stale on purpose
      row(small, FROM, { entitlement: "12", carriedForward: "0", accrued: "12", used: "10" }),
      row(over, FROM, { carriedForward: "0", accrued: String(ent), used: String(ent + 7) }),
      row(gone, FROM, { carriedForward: "5", accrued: String(ent), used: "0" }),
      row(preset, FROM, { carriedForward: "1", accrued: String(ent), used: String(ent) }),
      row(preset, TO, { entitlement: "24", carriedForward: "0" }),
    ]);

    const { lines } = await rolloverLeaveYear(actor, TO);
    const mine = lines.filter((l) => empIds.includes(l.employeeId));
    const by = new Map(mine.map((l) => [l.employeeId, l]));
    expect(by.get(big)).toMatchObject({ closing: 3 + ent - 10, carried: 5, lapsed: 3 + ent - 10 - 5 });
    expect(by.get(small)).toMatchObject({ closing: 2, carried: 2, lapsed: 0 });
    expect(by.get(over)).toMatchObject({ closing: -7, carried: 0, lapsed: 0 });
    expect(by.has(gone)).toBe(false);

    const read = async () => {
      const rows = await db
        .select()
        .from(leaveBalances)
        .where(and(inArray(leaveBalances.employeeId, empIds), eq(leaveBalances.year, TO)));
      return new Map(rows.map((r) => [r.employeeId, r]));
    };
    const after = await read();
    expect(after.get(big)?.carriedForward).toBe("5");
    expect(after.get(small)).toMatchObject({ carriedForward: "2", entitlement: "12" }); // override follows
    expect(after.get(over)?.carriedForward).toBe("0");
    expect(after.has(gone)).toBe(false);
    expect(after.get(preset)).toMatchObject({ carriedForward: "1", entitlement: "24" }); // HR's TO override wins

    // Re-running changes nothing.
    await rolloverLeaveYear(actor, TO);
    const again = await read();
    for (const [id, r] of after) expect(again.get(id)?.carriedForward).toBe(r.carriedForward);
  });

  it("is HR-only", async () => {
    await expect(rolloverLeaveYear({ id: 0, roles: ["viewer" as const] }, TO)).rejects.toThrow();
  });

  it("1 January run carries over first, then accrues — as the system (no user)", async () => {
    // 1 Jan 2099, 06:00 IST: carries 2098 → 2099 (rows from the test above), then
    // accrues 2099 to date — 0 months, since 2099 is in the future.
    const res = await runMonthlyLeaveJob(new Date(Date.UTC(TO, 0, 1, 0, 30)));
    expect(res.year).toBe(TO);
    expect(res.carryOver?.year).toBe(TO);
    expect(res.carryOver?.employees).toBeGreaterThanOrEqual(4);
    const rows = await db
      .select()
      .from(leaveBalances)
      .where(and(inArray(leaveBalances.employeeId, empIds), eq(leaveBalances.year, TO)));
    const big = rows.find((r) => r.employeeId === empIds[0]);
    expect(big).toMatchObject({ carriedForward: "5", accrued: "0", updatedBy: null });
  });

  it("any other 1st only accrues — no carry-over, HR's edits survive", async () => {
    await db
      .update(leaveBalances)
      .set({ carriedForward: "3.5" })
      .where(and(eq(leaveBalances.employeeId, empIds[0]), eq(leaveBalances.year, TO)));
    const res = await runMonthlyLeaveJob(new Date(Date.UTC(TO, 1, 1, 0, 30)));
    expect(res.carryOver).toBeNull();
    const [row] = await db
      .select()
      .from(leaveBalances)
      .where(and(eq(leaveBalances.employeeId, empIds[0]), eq(leaveBalances.year, TO)));
    expect(row.carriedForward).toBe("3.5");
  });

  afterAll(async () => {
    if (empIds.length) await db.delete(leaveBalances).where(inArray(leaveBalances.employeeId, empIds));
    // The monthly job also created 2099 rows for every other active employee.
    await db.delete(leaveBalances).where(eq(leaveBalances.year, TO));
    for (const id of empIds) await db.delete(employeeProfiles).where(eq(employeeProfiles.id, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
  });
});
