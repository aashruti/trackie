import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  bigserial,
  text,
  integer,
  numeric,
  timestamp,
  date,
  boolean,
  pgEnum,
  primaryKey,
  time,
  jsonb,
  unique,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  ROLES,
  CATEGORIES,
  SEMESTERS,
  STATUSES,
  MODES,
  DIRECTIONS,
  ACCOUNT_TYPES,
  TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_COMMENT_KINDS,
  LEAD_STAGES,
  ACTIVITY_TYPES,
  EMPLOYEE_STATUSES,
  LEAVE_REQUEST_STATUSES,
  LEAVE_ACCRUAL_MODES,
  ATTENDANCE_DAY_TYPES,
  ATTENDANCE_SOURCES,
  UPLOAD_STATUSES,
  PAYROLL_RUN_STATUSES,
  LATE_LOP_MODES,
  PROGRAM_STATUSES,
  DELIVERY_EVENT_STATUSES,
  DELIVERY_ACTIVITY_TYPES,
  TASK_BOARDS,
} from "./enums";

export const roleEnum = pgEnum("role", ROLES);
export const categoryEnum = pgEnum("category", CATEGORIES);
export const semesterEnum = pgEnum("semester", SEMESTERS);
export const statusEnum = pgEnum("status", STATUSES);
export const modeEnum = pgEnum("mode", MODES);
export const directionEnum = pgEnum("direction", DIRECTIONS);
export const accountTypeEnum = pgEnum("account_type", ACCOUNT_TYPES);
export const taskStatusEnum = pgEnum("task_status", TASK_STATUSES);
export const taskPriorityEnum = pgEnum("task_priority", TASK_PRIORITIES);
export const taskCommentKindEnum = pgEnum("task_comment_kind", TASK_COMMENT_KINDS);
export const leadStageEnum = pgEnum("lead_stage", LEAD_STAGES);
export const activityTypeEnum = pgEnum("activity_type", ACTIVITY_TYPES);
export const employeeStatusEnum = pgEnum("employee_status", EMPLOYEE_STATUSES);
export const leaveRequestStatusEnum = pgEnum("leave_request_status", LEAVE_REQUEST_STATUSES);
export const leaveAccrualModeEnum = pgEnum("leave_accrual_mode", LEAVE_ACCRUAL_MODES);
export const attendanceDayTypeEnum = pgEnum("attendance_day_type", ATTENDANCE_DAY_TYPES);
export const attendanceSourceEnum = pgEnum("attendance_source", ATTENDANCE_SOURCES);
export const uploadStatusEnum = pgEnum("upload_status", UPLOAD_STATUSES);
export const payrollRunStatusEnum = pgEnum("payroll_run_status", PAYROLL_RUN_STATUSES);
export const lateLopModeEnum = pgEnum("late_lop_mode", LATE_LOP_MODES);
export const programStatusEnum = pgEnum("program_status", PROGRAM_STATUSES);
export const deliveryEventStatusEnum = pgEnum("delivery_event_status", DELIVERY_EVENT_STATUSES);
export const deliveryActivityTypeEnum = pgEnum("delivery_activity_type", DELIVERY_ACTIVITY_TYPES);
export const taskBoardEnum = pgEnum("task_board", TASK_BOARDS);

// Base-entity columns on every audited table. created_by/updated_by are the
// actor-delivery mechanism for the audit triggers (the app writes updated_by on
// every mutation; the trigger reads it) — nullable because pre-migration rows,
// seed scripts, and the users self-reference have no known author. updated_at
// and version are maintained by the stamp_row() trigger and should never be
// set by app code.
export const baseColumns = {
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  createdBy: integer("created_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  updatedBy: integer("updated_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  version: integer("version").notNull().default(1),
};

export const oems = pgTable("oems", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull().unique(),
  // True when the "OEM" is Datagami itself (own product → no external transfer).
  isSelf: boolean("is_self").notNull().default(false),
});

// Manual grouping of accounts that belong to ONE university, for the grouped
// profitability view (cumulative sales + delivery numbers). An account belongs
// to at most one group; deleting a group merely ungroups its members.
// Spec: docs/superpowers/specs/2026-07-14-account-groups-design.md
export const accountGroups = pgTable("account_groups", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull().unique(),
});

export const accounts = pgTable("accounts", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull(),
  type: accountTypeEnum("type").notNull().default("university"),
  city: text("city"),
  latitude: numeric("latitude", { precision: 9, scale: 6 }),
  longitude: numeric("longitude", { precision: 9, scale: 6 }),
  guestHouseAvailable: boolean("guest_house_available"),
  guestHouseCostPerNight: numeric("guest_house_cost_per_night", { precision: 12, scale: 2 }),
  oemId: integer("oem_id")
    .notNull()
    .references(() => oems.id),
  // Null → ungrouped. set null so deleting a group never touches accounts.
  groupId: integer("group_id").references(() => accountGroups.id, { onDelete: "set null" }),
}, (table) => [
  check("accounts_coordinates_pair_check", sql`(${table.latitude} IS NULL) = (${table.longitude} IS NULL)`),
  check("accounts_latitude_range_check", sql`${table.latitude} IS NULL OR ${table.latitude} BETWEEN -90 AND 90`),
  check("accounts_longitude_range_check", sql`${table.longitude} IS NULL OR ${table.longitude} BETWEEN -180 AND 180`),
  check("accounts_guest_house_cost_check", sql`${table.guestHouseCostPerNight} IS NULL OR ${table.guestHouseCostPerNight} >= 0`),
  check(
    "accounts_guest_house_cost_requires_available_check",
    sql`${table.guestHouseCostPerNight} IS NULL OR ${table.guestHouseAvailable} IS TRUE`,
  ),
]);

// External accommodation alternatives for university visits. Kept as rows
// rather than account columns so each campus can maintain any number of
// preferred booking choices shared by Sales and Delivery.
export const accountStayOptions = pgTable("account_stay_options", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  address: text("address"),
  costPerNight: numeric("cost_per_night", { precision: 12, scale: 2 }),
  bookingUrl: text("booking_url"),
  contactPhone: text("contact_phone"),
}, (table) => [
  index("account_stay_options_account_id_idx").on(table.accountId),
  check(
    "account_stay_options_cost_check",
    sql`${table.costPerNight} IS NULL OR ${table.costPerNight} >= 0`,
  ),
]);

export const academicYears = pgTable("academic_years", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  label: text("label").notNull().unique(), // "FY26–27"
});

export const invoices = pgTable("invoices", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id),
  yearId: integer("year_id")
    .notNull()
    .references(() => academicYears.id),
  category: categoryEnum("category").notNull(),
  semester: semesterEnum("semester").notNull().default("none"),
  students: integer("students").notNull().default(0),
  priceToUni: numeric("price_to_uni").notNull().default("0"),
  priceToDatagami: numeric("price_to_datagami").notNull().default("0"),
  gstRate: numeric("gst_rate").notNull().default("0.18"),
  tdsRate: numeric("tds_rate").notNull().default("0.10"),
  // Advance/prepayment netted from the University bill's taxable value.
  advanceAdj: numeric("advance_adj").notNull().default("0"),
  // Independently netted from the OEM's taxable payment value.
  oemAdvanceAdj: numeric("oem_advance_adj").notNull().default("0"),
  invoiceDate: date("invoice_date"),
  dueDate: date("due_date"),
  status: statusEnum("status").notNull().default("raised"),
});

export const cohorts = pgTable("cohorts", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  invoiceId: integer("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  enrollmentYear: text("enrollment_year").notNull(), // "2024-25"
  count: integer("count").notNull().default(0),
  // Per-cohort locked-in prices. Null → fall back to the invoice's price.
  priceToUni: numeric("price_to_uni"),
  priceToDatagami: numeric("price_to_datagami"),
});

export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  invoiceId: integer("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  direction: directionEnum("direction").notNull(),
  paidOn: date("paid_on").notNull(),
  amount: numeric("amount").notNull(),
  mode: modeEnum("mode").notNull(),
  ref: text("ref"),
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull().default("viewer"),
  // Set when the user confirms their email via the verification link.
  // Notification emails are only sent to verified addresses.
  emailVerifiedAt: timestamp("email_verified_at"),
});

/**
 * One row per signed-in session. The JWT carries this row's id as `sid`; the
 * auth jwt callback checks it every request, so deleting a row revokes that
 * session on its next request.
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_user_id_idx").on(t.userId)],
);

export const userAccounts = pgTable(
  "user_accounts",
  {
    ...baseColumns,
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: integer("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.accountId] })],
);

/**
 * A user's role SET — they hold one or more. Effective access is the union.
 * users.role (scalar) is kept as a rollback seed during the transition; this
 * table is the source of truth for authz.
 */
export const userRoles = pgTable(
  "user_roles",
  {
    ...baseColumns,
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.role] }), index("user_roles_user_id_idx").on(t.userId)],
);

/* =============================================================================
   WORKSPACE — Team board (internal delivery / issue tracking)
   Tasks link to a real account (null → Internal) and a real user as assignee
   (null → unassigned). The OEM chip is derived from the account. Assigning a
   task for an account the assignee isn't on is rejected in the DAL.
   ============================================================================= */
export const tasks = pgTable("tasks", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  title: text("title").notNull(),
  // Null → "Internal" (no account).
  accountId: integer("account_id").references(() => accounts.id, { onDelete: "set null" }),
  // Null → unassigned. set null (not cascade) so deleting a user orphans, not drops, the task.
  assigneeId: integer("assignee_id").references(() => users.id, { onDelete: "set null" }),
  priority: taskPriorityEnum("priority").notNull().default("medium"),
  tags: text("tags").array().notNull().default(sql`ARRAY[]::text[]`),
  startDate: date("start_date"),
  dueDate: date("due_date"),
  status: taskStatusEnum("status").notNull().default("backlog"),
  // When the task entered "done" — drives the board's recency window (old done
  // tasks are hidden by default so the board stays bounded).
  completedAt: timestamp("completed_at"),
  // Which kanban this task lives on. The delivery team gets its own board;
  // existing rows stay on "team".
  board: taskBoardEnum("board").notNull().default("team"),
  // Delivery-board tasks may carry program context (null elsewhere). set null so
  // deleting a program orphans, not drops, its tasks.
  programId: integer("program_id").references(() => programs.id, { onDelete: "set null" }),
});

// Worklog / comment thread on a task.
export const taskComments = pgTable("task_comments", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  taskId: integer("task_id")
    .notNull()
    .references(() => tasks.id, { onDelete: "cascade" }),
  kind: taskCommentKindEnum("kind").notNull().default("comment"),
  author: text("author").notNull(),
  body: text("body").notNull(),
});

/* =============================================================================
   WORKSPACE — Leads CRM (sales pipeline)
   Ported from the prototype's `leads` array. Prospects are NOT existing accounts,
   so `oem` is free text and the contact card is inlined on the lead row.
   ============================================================================= */
export const leads = pgTable("leads", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  prospect: text("prospect").notNull(),
  city: text("city"),
  oem: text("oem"),
  owner: text("owner").notNull(),
  stage: leadStageEnum("stage").notNull().default("new"),
  // Estimated value is DERIVED: students × priceToUni. Stored for sort/sum.
  value: numeric("value").notNull().default("0"),
  students: integer("students").notNull().default(0),
  // Per-seat estimates → drive value + margin (mirrors the invoice model).
  priceToUni: numeric("price_to_uni").notNull().default("0"),
  priceToDatagami: numeric("price_to_datagami").notNull().default("0"),
  nextAction: text("next_action"),
  nextDate: date("next_date"),
  source: text("source"),
  contactName: text("contact_name"),
  contactRole: text("contact_role"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  // Why a lead was marked lost (set when stage = 'lost').
  lostReason: text("lost_reason"),
  // Who created the lead — its owner can convert it (when won) without super-admin.
  createdByUserId: integer("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  // Set once a (won) lead is converted into a real account.
  convertedAccountId: integer("converted_account_id").references(() => accounts.id, {
    onDelete: "set null",
  }),
});

// Scheduled follow-ups / reminders on a lead (a lead can have several).
export const leadFollowups = pgTable("lead_followups", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  leadId: integer("lead_id")
    .notNull()
    .references(() => leads.id, { onDelete: "cascade" }),
  action: text("action").notNull(),
  dueDate: date("due_date"),
  done: boolean("done").notNull().default(false),
});

export const leadActivities = pgTable("lead_activities", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  leadId: integer("lead_id")
    .notNull()
    .references(() => leads.id, { onDelete: "cascade" }),
  type: activityTypeEnum("type").notNull().default("note"),
  author: text("author").notNull(),
  body: text("body").notNull(),
  // Human display date ("16 Jun 2026"); `occurredAt` drives reverse-chron order.
  dateLabel: text("date_label").notNull(),
  occurredAt: timestamp("occurred_at").notNull().defaultNow(),
});

/* =============================================================================
   HR MODULE — Leave, Attendance & Payroll
   An app user becomes an "employee" when an employee_profiles row exists for
   them (1:1). The `hr` role (see enums) manages this module and can override
   records; super-admin keeps full access. Design & rules:
   docs/superpowers/specs/2026-07-01-hr-leave-attendance-payroll-design.md
   ============================================================================= */

// Work schedule a shift defines — drives late (LC) / early-leave (LE) detection.
export const shifts = pgTable("shifts", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull(), // "General", "Early", "Late"
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  // Grace after start before an arrival counts as late.
  graceMinutes: integer("grace_minutes").notNull().default(0),
  // Late beyond this many minutes past grace → the day is a half-day (null = off).
  halfDayAfterMinutes: integer("half_day_after_minutes"),
  // Leaving this many minutes before end → flagged as leaving-early (null = off).
  earlyLeaveBeforeMinutes: integer("early_leave_before_minutes"),
  // Worked-minutes that count as a full day.
  fullDayMinutes: integer("full_day_minutes").notNull().default(480),
});

// 1:1 with users. Presence of a row = "this user is an employee".
export const employeeProfiles = pgTable("employee_profiles", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  userId: integer("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  employeeCode: text("employee_code").notNull().unique(), // "DG008" (roster code)
  altCodes: text("alt_codes").array().notNull().default(sql`ARRAY[]::text[]`), // {"TH095"}
  // Device ENROLLMENT number (e.g. "8") — how the fingerprint report identifies
  // this person; distinct from DG/TH codes.
  biometricId: text("biometric_id"),
  designation: text("designation"),
  dateOfJoining: date("date_of_joining"),
  // Last working day of a leaver; payroll pays through this date, then stops.
  dateOfLeaving: date("date_of_leaving"),
  monthlySalary: numeric("monthly_salary").notNull().default("0"), // gross
  // Monthly deductions applied on payslips (₹200 PT default = Maharashtra rate).
  insuranceMonthly: numeric("insurance_monthly").notNull().default("0"),
  tdsMonthly: numeric("tds_monthly").notNull().default("0"),
  professionalTax: numeric("professional_tax").notNull().default("200"),
  shiftId: integer("shift_id").references(() => shifts.id, { onDelete: "set null" }),
  weeklyOffDay: integer("weekly_off_day").default(0), // 0=Sun … 6=Sat
  // Optional recurring WFH day. Saturday is a company-wide working day and is
  // recorded as Present, so there is no WFH default.
  wfhDay: integer("wfh_day"),
  dob: date("dob"),
  pan: text("pan"),
  aadhar: text("aadhar"),
  phone: text("phone"),
  // [{ name, relation, number }, …]
  emergencyContacts: jsonb("emergency_contacts"),
  status: employeeStatusEnum("status").notNull().default("active"),
});

// A user's saved email signature (1:1 with users). Deliberately a copy, not a
// link to employee_profiles: designation and phone only seed the first draft, so
// an employee styling their signature never edits their HR record.
export const emailSignatures = pgTable("email_signatures", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  userId: integer("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  title: text("title").notNull(),
  email: text("email").notNull(),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  accentColor: text("accent_color").notNull(),
  showAddress: boolean("show_address").notNull().default(true),
  showEdudron: boolean("show_edudron").notNull().default(true),
  layout: text("layout").notNull().default("card"), // "card" | "plain"
  font: text("font").notNull().default("sans"), // "sans" | "serif"
  signOff: text("sign_off").notNull().default(""),
  company: text("company").notNull().default("Datagami Technology Services Pvt. Ltd"),
  extraLine: text("extra_line").notNull().default(""),
  badge: text("badge").notNull().default("none"), // key into BADGES
  showEmail: boolean("show_email").notNull().default(true),
  showWebsite: boolean("show_website").notNull().default(true),
});

// Company holiday calendar (paid days off, excluded from working days).
export const holidays = pgTable("holidays", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  date: date("date").notNull().unique(),
  name: text("name").notNull(),
});

// Single-row (id=1) HR policy config — late→LOP rule, cycle, working-days basis.
export const hrSettings = pgTable("hr_settings", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  lateLopMode: lateLopModeEnum("late_lop_mode").notNull().default("late-count"),
  latesPerLopDay: integer("lates_per_lop_day").notNull().default(3),
  absentIsLop: boolean("absent_is_lop").notNull().default(true),
  workingDaysBasis: text("working_days_basis").notNull().default("calendar-minus-offs"),
  // Attendance/payroll cycle runs cycleStartDay → (start-1) of next month (26→25).
  cycleStartDay: integer("cycle_start_day").notNull().default(26),
  // Shared inbox always CC'd on leave-application notifications (no verification
  // needed — it's a controlled address). Blank → no shared CC.
  notificationEmail: text("notification_email").default("hr@datagami.in"),
  updatedByUserId: integer("updated_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
});

// HR-configurable leave types (Casual, Sick, Earned, Unpaid, Comp-off, …).
export const leaveTypes = pgTable("leave_types", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull(),
  code: text("code").notNull().unique(), // maps to grid codes (CL, SL, …)
  isPaid: boolean("is_paid").notNull().default(true),
  accrualMode: leaveAccrualModeEnum("accrual_mode").notNull().default("monthly"),
  annualEntitlement: numeric("annual_entitlement").notNull().default("0"), // "Total" e.g. 18
  monthlyAccrual: numeric("monthly_accrual").notNull().default("0"), // e.g. 1.5
  active: boolean("active").notNull().default(true),
});

// Per employee / leave type / calendar year. balance = carried + accrued − used.
export const leaveBalances = pgTable(
  "leave_balances",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employeeProfiles.id, { onDelete: "cascade" }),
    leaveTypeId: integer("leave_type_id")
      .notNull()
      .references(() => leaveTypes.id, { onDelete: "cascade" }),
    year: integer("year").notNull(), // calendar year
    // Per-employee annual entitlement override; null → inherit the leave type's default.
    entitlement: numeric("entitlement"),
    carriedForward: numeric("carried_forward").notNull().default("0"), // "Last Year's"
    accrued: numeric("accrued").notNull().default("0"), // accrual-to-date
    used: numeric("used").notNull().default("0"),
    unpaidTaken: numeric("unpaid_taken").notNull().default("0"), // "Unpaid TO"
  },
  (t) => [unique().on(t.employeeId, t.leaveTypeId, t.year)],
);

export const leaveRequests = pgTable("leave_requests", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  employeeId: integer("employee_id")
    .notNull()
    .references(() => employeeProfiles.id, { onDelete: "cascade" }),
  leaveTypeId: integer("leave_type_id")
    .notNull()
    .references(() => leaveTypes.id),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  isHalfDay: boolean("is_half_day").notNull().default(false),
  days: numeric("days").notNull(), // computed working days (skips off/holiday)
  reason: text("reason").notNull(),
  status: leaveRequestStatusEnum("status").notNull().default("pending"),
  reviewedByUserId: integer("reviewed_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"),
});

// One HR upload of a scanner file.
export const attendanceUploads = pgTable("attendance_uploads", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  uploadedByUserId: integer("uploaded_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  fileName: text("file_name").notNull(),
  blobUrl: text("blob_url"), // Vercel Blob raw file
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  rowCount: integer("row_count").notNull().default(0),
  matchedCount: integer("matched_count").notNull().default(0),
  unmatchedCount: integer("unmatched_count").notNull().default(0),
  status: uploadStatusEnum("status").notNull().default("parsed"),
});

// Raw parsed rows from an upload (audit / re-collapse). Optional for already-daily
// device reports; used when a format needs punch-level retention.
export const attendancePunches = pgTable("attendance_punches", {
  id: serial("id").primaryKey(),
  uploadId: integer("upload_id")
    .notNull()
    .references(() => attendanceUploads.id, { onDelete: "cascade" }),
  code: text("code").notNull(), // enrollment/emp code as printed
  employeeId: integer("employee_id").references(() => employeeProfiles.id, {
    onDelete: "set null",
  }),
  punchAt: timestamp("punch_at").notNull(),
  raw: text("raw"),
});

// The daily attendance truth table — one row per employee per day.
export const attendanceRecords = pgTable(
  "attendance_records",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employeeProfiles.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    dayType: attendanceDayTypeEnum("day_type").notNull(),
    isLate: boolean("is_late").notNull().default(false), // LC
    lateMinutes: integer("late_minutes").notNull().default(0),
    isEarlyLeave: boolean("is_early_leave").notNull().default(false), // LE
    earlyMinutes: integer("early_minutes").notNull().default(0),
    firstIn: time("first_in"),
    lastOut: time("last_out"),
    workedMinutes: integer("worked_minutes").notNull().default(0),
    lopDays: numeric("lop_days").notNull().default("0"), // 0 / 0.5 / 1 for this day
    source: attendanceSourceEnum("source").notNull(),
    note: text("note"),
    overriddenByUserId: integer("overridden_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    uploadId: integer("upload_id").references(() => attendanceUploads.id, {
      onDelete: "set null",
    }),
  },
  (t) => [unique().on(t.employeeId, t.date)],
);

// A monthly payroll cycle (labeled by its end month). 26→25 by default.
export const payrollRuns = pgTable(
  "payroll_runs",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    month: integer("month").notNull(), // 1-12 (cycle end month)
    year: integer("year").notNull(),
    status: payrollRunStatusEnum("status").notNull().default("draft"),
    generatedByUserId: integer("generated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    finalizedAt: timestamp("finalized_at"),
  },
  (t) => [unique().on(t.month, t.year)],
);

export const payslips = pgTable(
  "payslips",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    runId: integer("run_id")
      .notNull()
      .references(() => payrollRuns.id, { onDelete: "cascade" }),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employeeProfiles.id, { onDelete: "cascade" }),
    baseSalary: numeric("base_salary").notNull(), // gross
    workingDays: numeric("working_days").notNull(),
    presentDays: numeric("present_days").notNull(),
    paidLeaveDays: numeric("paid_leave_days").notNull().default("0"),
    lopDays: numeric("lop_days").notNull().default("0"),
    lopAmount: numeric("lop_amount").notNull().default("0"),
    // Salary-sheet model: perDay = gross/30, earned = perDay × daysWorked,
    // components are % of gross, deductions applied to reach net.
    perDay: numeric("per_day").notNull().default("0"),
    daysWorked: numeric("days_worked").notNull().default("0"),
    earnedGross: numeric("earned_gross").notNull().default("0"),
    basic: numeric("basic").notNull().default("0"),
    hra: numeric("hra").notNull().default("0"),
    otherAllowance: numeric("other_allowance").notNull().default("0"),
    insurance: numeric("insurance").notNull().default("0"),
    professionalTax: numeric("professional_tax").notNull().default("0"),
    tds: numeric("tds").notNull().default("0"),
    additions: numeric("additions").notNull().default("0"),
    netPay: numeric("net_pay").notNull(),
    breakdown: jsonb("breakdown"), // itemized lines for transparency
  },
  (t) => [unique().on(t.runId, t.employeeId)],
);

/* =============================================================================
   DELIVERY MODULE — Programs, Events & Activities
   The delivery team executes what sales sold. One account can run several
   programs at once, each with its OWN provider (oems) and teaching style
   (delivery_methods) — e.g. Medica runs an IBM D2S program AND a Datagami T3
   program. Events under a program carry an allocated budget; spend is NEVER
   stored — it is Σ delivery_activities.cost at read time. The `delivery` role
   (see enums) manages this module; admin (sales) gets read access for the
   renewal report. Design & rules:
   docs/superpowers/specs/2026-07-14-delivery-module-design.md
   ============================================================================= */

// Teaching-style catalogue ("Direct to Students" D2S, "Teach the Teacher" T3, …)
// managed in Delivery settings. Deactivate rather than delete once in use — the
// FK from programs is `no action`, so deleting an in-use method fails loudly.
export const deliveryMethods = pgTable("delivery_methods", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  name: text("name").notNull(),
  code: text("code").notNull().unique(), // "D2S", "T3"
  description: text("description"),
  active: boolean("active").notNull().default(true),
});

// Managed list of PO vendors: who issued the PO and is billed (e.g. a
// reseller). Independent of the provider (oems). Managed in Delivery settings;
// deactivated, never deleted. Names are unique case-insensitively. Separate
// from any future SME/PI vendor list.
export const poVendors = pgTable(
  "po_vendors",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("po_vendors_name_lower_idx").on(sql`lower(${t.name})`)],
);

// A sold program being delivered under an account.
export const programs = pgTable("programs", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  // cascade: deleting an account sweeps its delivery data (deleteAccount in the
  // finance DAL stays untouched — it never has to know programs exist).
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  // Provider of THIS program (IBM vs Datagami) — independent of the account's
  // sales-side oemId, since one university can run programs from two providers.
  oemId: integer("oem_id")
    .notNull()
    .references(() => oems.id),
  deliveryMethodId: integer("delivery_method_id")
    .notNull()
    .references(() => deliveryMethods.id),
  name: text("name").notNull(),
  description: text("description"),
  status: programStatusEnum("status").notNull().default("active"),
  startDate: date("start_date"),
  endDate: date("end_date"),
  // Optional program-level budget envelope (null = untracked; per-event budgets
  // are the operative limit either way).
  totalBudget: numeric("total_budget"),
  // Purchase-order tracking.
  poNumber: text("po_number"),
  poDate: date("po_date"),
  poValue: numeric("po_value"),
  gstRate: numeric("gst_rate").notNull().default("18"),
  // Deprecated: superseded by vendor_id; kept for one release, drop in a later migration.
  // The app no longer reads or writes it.
  vendor: text("vendor"),
  vendorId: integer("vendor_id").references(() => poVendors.id),
}, (t) => [index("programs_vendor_idx").on(t.vendorId)]);

// A budgeted event under a program (workshop, hackathon, guest lecture…).
export const deliveryEvents = pgTable("delivery_events", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  programId: integer("program_id")
    .notNull()
    .references(() => programs.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  venue: text("venue"),
  startDate: date("start_date").notNull(),
  endDate: date("end_date"), // null = single-day event
  // Allocated budget. Spend is derived (Σ activity costs), never stored.
  budget: numeric("budget").notNull().default("0"),
  status: deliveryEventStatusEnum("status").notNull().default("planned"),
  // Delivery owner running the event. set null so deleting a user orphans it.
  ownerUserId: integer("owner_user_id").references(() => users.id, { onDelete: "set null" }),
});

// Everything done under an event — the log that becomes the annual/renewal
// report, doubling as the expense ledger via `cost` (0 = non-monetary).
export const deliveryActivities = pgTable("delivery_activities", {
  id: serial("id").primaryKey(),
  ...baseColumns,
  eventId: integer("event_id")
    .notNull()
    .references(() => deliveryEvents.id, { onDelete: "cascade" }),
  type: deliveryActivityTypeEnum("type").notNull().default("note"),
  title: text("title").notNull(),
  body: text("body"),
  activityDate: date("activity_date").notNull(),
  cost: numeric("cost").notNull().default("0"),
  // Attribution: FK for integrity + display-name snapshot (mirrors
  // lead_activities.author) so renames/deletions don't erase report history.
  createdByUserId: integer("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  author: text("author").notNull(),
});

// Payments received against a program's PO.
export const programPayments = pgTable(
  "program_payments",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    programId: integer("program_id")
      .notNull()
      .references(() => programs.id, { onDelete: "cascade" }),
    receivedDate: date("received_date").notNull(),
    amount: numeric("amount").notNull(),
    tds: numeric("tds").notNull().default("0"),
    reference: text("reference"),
    note: text("note"),
  },
  (t) => [
    index("program_payments_program_idx").on(t.programId),
    check("program_payments_amount_check", sql`${t.amount} > 0`),
    check("program_payments_tds_check", sql`${t.tds} >= 0`),
  ],
);

// Files attached to a program: PO documents (paymentId null) or payment proofs.
export const programFiles = pgTable(
  "program_files",
  {
    id: serial("id").primaryKey(),
    ...baseColumns,
    programId: integer("program_id")
      .notNull()
      .references(() => programs.id, { onDelete: "cascade" }),
    paymentId: integer("payment_id").references(() => programPayments.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    pathname: text("pathname").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
  },
  (t) => [
    index("program_files_program_idx").on(t.programId),
    index("program_files_payment_idx").on(t.paymentId),
  ],
);

// Immutable audit trail written by the audit_row() trigger (see the
// audit-foundation migration). Not itself audited — no ...baseColumns.
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at").notNull().defaultNow(),
    tableName: text("table_name").notNull(),
    op: text("op").notNull(), // INSERT | UPDATE | DELETE
    rowId: text("row_id"), // text so it survives the row's deletion; null for composite-PK tables
    // Deliberately NO .references(users.id). An audit log must outlive the data
    // it audits, and an FK breaks that two ways: ON DELETE SET NULL retroactively
    // strips attribution from a departed user's whole audit history, and the FK
    // aborts cascade deletes mid-flight when a cascaded row's updated_by is the
    // user being deleted. Readers LEFT JOIN users to resolve names, which works
    // fine against a plain integer.
    actorId: integer("actor_id"),
    before: jsonb("before"),
    after: jsonb("after"),
  },
  (t) => [
    index("audit_log_table_at_idx").on(t.tableName, t.at),
    index("audit_log_actor_at_idx").on(t.actorId, t.at),
  ],
);
