import {
  doublePrecision,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { Component } from "@/domain/commission";
import type { RowError } from "@/domain/import/rows";

const id = () => text("id").primaryKey();
const amount = (name: string) => bigint(name, { mode: "number" });
const stamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
const companyId = () =>
  text("company_id")
    .notNull()
    .references(() => companies.id);

export const companies = pgTable("companies", {
  id: id(),
  name: text("name").notNull(),
  currency: text("currency").notNull().default("SAR"),
  timeZone: text("time_zone").notNull().default("Asia/Riyadh"),
  defaultLocale: text("default_locale", { enum: ["ar", "en", "ur"] })
    .notNull()
    .default("ar"),
  sellingWeekdays: integer("selling_weekdays").array().notNull(),
  weekStartsOn: integer("week_starts_on").notNull().default(0),
  behindPct: integer("behind_pct").notNull().default(10),
  /** The company admin's AI switch (plan 3): off until he turns it on after reading the data-use notice. */
  aiEnabled: boolean("ai_enabled").notNull().default(false),
  ...stamps(),
});

export const holidays = pgTable(
  "holidays",
  {
    id: id(),
    companyId: companyId(),
    date: date("date", { mode: "string" }).notNull(),
    name: text("name"),
    ...stamps(),
  },
  (t) => [uniqueIndex("holidays_company_date").on(t.companyId, t.date)],
);

export const users = pgTable("users", {
  id: id(),
  companyId: companyId(),
  role: text("role", { enum: ["rep", "supervisor", "admin", "owner"] }).notNull(),
  name: text("name").notNull(),
  login: text("login").notNull().unique(),
  locale: text("locale", { enum: ["ar", "en", "ur"] })
    .notNull()
    .default("ar"),
  supervisorId: text("supervisor_id").references((): AnyPgColumn => users.id),
  pinHash: text("pin_hash"),
  /** Admins and owners only; reps and supervisors sign in with a PIN. */
  passwordHash: text("password_hash"),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  /** When the last sign-in try was reserved; a counter left at the limit recovers once this is older than the lock window. */
  failedAt: timestamp("failed_at", { withTimezone: true }),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  active: boolean("active").notNull().default(true),
  /** The version of the one-time AI notice this user accepted; 0 = never (plan 3). */
  aiNoticeVersion: integer("ai_notice_version").notNull().default(0),
  aiNoticeAt: timestamp("ai_notice_at", { withTimezone: true }),
  /** When this user last signed in (a session was created); for the access review (plan 4 F). */
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
  /** Set when an admin deleted this person's personal data on request (plan 4 F): the row stays as "Former rep". */
  erasedAt: timestamp("erased_at", { withTimezone: true }),
  ...stamps(),
});

export const invites = pgTable("invites", {
  id: id(),
  companyId: companyId(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  ...stamps(),
});

export const sessions = pgTable("sessions", {
  id: id(),
  companyId: companyId(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ...stamps(),
});

export const targetLines = pgTable(
  "target_lines",
  {
    id: id(),
    companyId: companyId(),
    code: text("code").notNull(),
    nameAr: text("name_ar").notNull(),
    nameEn: text("name_en").notNull(),
    nameUr: text("name_ur").notNull(),
    unit: text("unit", { enum: ["cases", "value", "outlets"] }).notNull(),
    kind: text("kind", { enum: ["sales", "collection", "coverage"] }).notNull(),
    sort: integer("sort").notNull().default(0),
    active: boolean("active").notNull().default(true),
    /** Optional category the line belongs to (`beverage`, `food`, ...): group subtotals are the sum of its lines, never stored. */
    groupCode: text("group_code"),
    /** Optional package size in millilitres (185, 250, 320): a report row naming `<N>مل` goes to the active sales line of that size. */
    sizeMl: integer("size_ml"),
    /** How many packs (shrink packs) make one case of this line (the 250 ml line: 5); null when the line is never sold in packs, so a report's Pack row is not converted for it. */
    packsPerCase: integer("packs_per_case"),
    /**
     * This line's figure is the sum of the named group's lines (the Kinza total = 185 + 250 + 320 ml):
     * while that group has active lines in the same unit, the rep never types it and every save
     * stores the sum; with no such lines it is an ordinary input. Null for an ordinary line.
     */
    sumOfGroup: text("sum_of_group"),
    ...stamps(),
  },
  (t) => [uniqueIndex("target_lines_company_code").on(t.companyId, t.code)],
);

export const targets = pgTable(
  "targets",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    year: integer("year").notNull(),
    month: integer("month").notNull(),
    lineId: text("line_id")
      .notNull()
      .references(() => targetLines.id),
    amount: amount("amount").notNull(),
    ...stamps(),
  },
  (t) => [uniqueIndex("targets_user_period_line").on(t.userId, t.year, t.month, t.lineId)],
);

/**
 * A rep's category target for one month, set apart from the sum of the category's line targets
 * (plan 4 B2). Optional: without a row the category's target is the sum of its lines, as before.
 * `group_code` names a category (`target_lines.group_code`); the amount is in the category's unit.
 * A stored 0 is a real target of zero. Carried into later months with the line targets
 * (`resolveTargets`, read time, never copied).
 */
export const categoryTargets = pgTable(
  "category_targets",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    year: integer("year").notNull(),
    month: integer("month").notNull(),
    groupCode: text("group_code").notNull(),
    amount: amount("amount").notNull(),
    ...stamps(),
  },
  (t) => [
    uniqueIndex("category_targets_user_period_group").on(t.userId, t.year, t.month, t.groupCode),
    index("category_targets_company_period").on(t.companyId, t.year, t.month),
    check("category_targets_amount", sql`${t.amount} >= 0`),
  ],
);

/** Every change to a monthly target, from the admin form or an Excel upload: who, when, old and new amount. */
export const targetChanges = pgTable(
  "target_changes",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** The line changed; null for a category target change (`groupCode`). Exactly one of the two is set. */
    lineId: text("line_id").references(() => targetLines.id),
    groupCode: text("group_code"),
    year: integer("year").notNull(),
    month: integer("month").notNull(),
    oldAmount: amount("old_amount"),
    newAmount: amount("new_amount"),
    source: text("source", { enum: ["form", "excel"] }).notNull(),
    changedBy: text("changed_by")
      .notNull()
      .references(() => users.id),
    uploadId: text("upload_id").references(() => uploads.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("target_changes_company_created").on(t.companyId, t.createdAt),
    check("target_changes_line_or_group", sql`(${t.lineId} IS NULL) <> (${t.groupCode} IS NULL)`),
  ],
);

export const dailyCloses = pgTable(
  "daily_closes",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    date: date("date", { mode: "string" }).notNull(),
    /**
     * A label of the last confirmed save (R74): `photo`/`voice` means a draft was read for this rep
     * and day and a confirm with its receipt followed within 24 hours; it is not evidence of where
     * the figures came from (the rep may have edited every field). A later confirm without a
     * receipt sets `manual`; `excel` is an admin upload's draft.
     */
    source: text("source", { enum: ["manual", "photo", "voice", "excel"] })
      .notNull()
      .default("manual"),
    status: text("status", { enum: ["draft", "confirmed"] })
      .notNull()
      .default("draft"),
    cashSales: amount("cash_sales").notNull().default(0),
    creditSales: amount("credit_sales").notNull().default(0),
    collections: amount("collections").notNull().default(0),
    expenses: amount("expenses").notNull().default(0),
    /**
     * The day's collected money by type (halalas): cash, card (POS / mada) and bank transfer, as a
     * collection report prints it. Optional breakdown of `collections`: 0 = not entered (closes
     * before migration 0026 hold 0 here and keep their `collections` figure).
     */
    collectedCash: amount("collected_cash").notNull().default(0),
    collectedPos: amount("collected_pos").notNull().default(0),
    collectedTransfer: amount("collected_transfer").notNull().default(0),
    loaded: amount("loaded").notNull().default(0),
    sold: amount("sold").notNull().default(0),
    returned: amount("returned").notNull().default(0),
    /**
     * Whether the rep entered any money figure (cash, credit, collections, expenses) on this close.
     * False: a close with sales only; the money columns then hold 0 meaning "not entered", and the
     * screens say so instead of showing a cash figure.
     */
    moneyEntered: boolean("money_entered").notNull().default(true),
    note: text("note"),
    ...stamps(),
  },
  (t) => [uniqueIndex("daily_closes_user_date").on(t.userId, t.date)],
);

export const closeLines = pgTable(
  "close_lines",
  {
    id: id(),
    companyId: companyId(),
    closeId: text("close_id")
      .notNull()
      .references(() => dailyCloses.id),
    lineId: text("line_id")
      .notNull()
      .references(() => targetLines.id),
    amount: amount("amount").notNull(),
    /** Who set `amount`: the rep, or an admin's Excel upload (which wins over the rep's value). */
    source: text("source", { enum: ["rep", "excel"] })
      .notNull()
      .default("rep"),
    /** For an excel line: what the rep typed himself (null when he has not). */
    repAmount: amount("rep_amount"),
    ...stamps(),
  },
  (t) => [uniqueIndex("close_lines_close_line").on(t.closeId, t.lineId)],
);

export const focusItems = pgTable("focus_items", {
  id: id(),
  companyId: companyId(),
  name: text("name").notNull(),
  nameEn: text("name_en"),
  nameUr: text("name_ur"),
  sku: text("sku"),
  unit: text("unit", { enum: ["cases", "value"] }).notNull(),
  target: amount("target").notNull(),
  startsOn: date("starts_on", { mode: "string" }).notNull(),
  endsOn: date("ends_on", { mode: "string" }).notNull(),
  /** Whether the item is asked on the rep's close screen; off until the admin turns it on. */
  showOnClose: boolean("show_on_close").notNull().default(false),
  ...stamps(),
});

export const focusAssignments = pgTable(
  "focus_assignments",
  {
    id: id(),
    companyId: companyId(),
    focusItemId: text("focus_item_id")
      .notNull()
      .references(() => focusItems.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    ...stamps(),
  },
  (t) => [uniqueIndex("focus_assignments_item_user").on(t.focusItemId, t.userId)],
);

export const closeFocus = pgTable(
  "close_focus",
  {
    id: id(),
    companyId: companyId(),
    closeId: text("close_id")
      .notNull()
      .references(() => dailyCloses.id),
    focusItemId: text("focus_item_id")
      .notNull()
      .references(() => focusItems.id),
    amount: amount("amount").notNull(),
    ...stamps(),
  },
  (t) => [uniqueIndex("close_focus_close_item").on(t.closeId, t.focusItemId)],
);

export const returns = pgTable("returns", {
  id: id(),
  companyId: companyId(),
  closeId: text("close_id")
    .notNull()
    .references(() => dailyCloses.id),
  description: text("description").notNull(),
  quantity: amount("quantity").notNull(),
  reason: text("reason", { enum: ["expired", "damaged", "other"] }).notNull(),
  ...stamps(),
});

export const schemes = pgTable(
  "schemes",
  {
    id: id(),
    companyId: companyId(),
    name: text("name").notNull(),
    year: integer("year").notNull(),
    month: integer("month").notNull(),
    /** The published components; an empty list while the month has only a draft. */
    components: jsonb("components").$type<Component[]>().notNull(),
    published: boolean("published").notNull().default(false),
    /** The admin's saved, valid, unpublished components; null when there is none. */
    draft: jsonb("draft").$type<Component[]>(),
    /** Bumped on every draft save and on publish; a save or publish naming an older value is stale. */
    draftRev: integer("draft_rev").notNull().default(0),
    /** Bumped on every publish; 0 while never published. */
    version: integer("version").notNull().default(0),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: text("published_by").references(() => users.id),
    ...stamps(),
  },
  (t) => [uniqueIndex("schemes_company_period").on(t.companyId, t.year, t.month)],
);

/** Every published version of a month's scheme, as published; `published_by` null for versions from before this log. */
export const schemeVersions = pgTable(
  "scheme_versions",
  {
    id: id(),
    companyId: companyId(),
    schemeId: text("scheme_id")
      .notNull()
      .references(() => schemes.id),
    version: integer("version").notNull(),
    components: jsonb("components").$type<Component[]>().notNull(),
    publishedBy: text("published_by").references(() => users.id),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("scheme_versions_scheme_version").on(t.schemeId, t.version)],
);

/**
 * A count of customers covered out of the customers in a rep's territory, as of a date, entered by
 * the rep, his supervisor or an admin. The latest `as_of` in a month (then the latest `created_at`)
 * is that month's coverage; older rows stay as the history.
 */
export const coverageUpdates = pgTable(
  "coverage_updates",
  {
    id: id(),
    companyId: companyId(),
    /** The rep the count is about. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    lineId: text("line_id")
      .notNull()
      .references(() => targetLines.id),
    covered: integer("covered").notNull(),
    total: integer("total").notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    /** Who typed it, and in which role. */
    enteredBy: text("entered_by")
      .notNull()
      .references(() => users.id),
    enteredRole: text("entered_role", { enum: ["rep", "supervisor", "admin", "owner"] }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("coverage_updates_user_line_as_of").on(t.userId, t.lineId, t.asOf),
    check("coverage_updates_counts", sql`${t.total} >= 1 AND ${t.covered} >= 0 AND ${t.covered} <= ${t.total}`),
  ],
);

/** Text in the three languages; `ar` is required and the fallback. */
export type LocalText = { ar: string; en?: string; ur?: string };

/** A message to one user, shown in the app. `ref` is what it is about (an incentive's component id). */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: ["incentive"] }).notNull(),
    title: jsonb("title").$type<LocalText>().notNull(),
    body: jsonb("body").$type<LocalText>().notNull(),
    ref: text("ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [index("notifications_user_created").on(t.userId, t.createdAt), index("notifications_company_ref").on(t.companyId, t.ref),
    index("notifications_unread").on(t.userId).where(sql`${t.readAt} is null`),
  ],
);

/** One admin upload attempt and its outcome; written even when nothing was applied. */
export const uploads = pgTable(
  "uploads",
  {
    id: id(),
    companyId: companyId(),
    kind: text("kind", { enum: ["targets", "daily"] }).notNull(),
    filename: text("filename").notNull(),
    rowCount: integer("row_count").notNull().default(0),
    /** The full count; `errors` keeps at most the first 200. */
    errorCount: integer("error_count").notNull().default(0),
    applied: boolean("applied").notNull().default(false),
    errors: jsonb("errors").$type<RowError[]>().notNull().default(sql`'[]'::jsonb`),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("uploads_company_created").on(t.companyId, t.createdAt)],
);

/** A company policy text kept for the assistant (plan 3). Plain text only; `sections` is derived from `body`. */
export const policyDocuments = pgTable(
  "policy_documents",
  {
    id: id(),
    companyId: companyId(),
    title: text("title").notNull(),
    locale: text("locale", { enum: ["ar", "en", "ur"] }).notNull(),
    body: text("body").notNull(),
    sections: jsonb("sections").$type<{ label: string; text: string }[]>().notNull().default(sql`'[]'::jsonb`),
    /** Version token: a save names the version it read and is refused as stale if another save got there first. */
    version: integer("version").notNull().default(0),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    ...stamps(),
  },
  (t) => [index("policy_documents_company_updated").on(t.companyId, t.updatedAt)],
);

/** How a company's report labels map to day-close fields (plan 3): extra labels per draft key, read by the report reader. */
export const aiFieldMaps = pgTable("ai_field_maps", {
  companyId: text("company_id")
    .primaryKey()
    .references(() => companies.id),
  aliases: jsonb("aliases").$type<Record<string, string[]>>().notNull().default(sql`'{}'::jsonb`),
  /** Version token: a save names the version it read and is refused as stale if another save got there first. */
  version: integer("version").notNull().default(0),
  updatedBy: text("updated_by")
    .notNull()
    .references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * AI request counters. One row per (scope, bucket, kind); a request reserves a slot with a single
 * conditional upsert (`src/server/ai/quota.ts`). `scope` is `user:<userId>`, `company:<companyId>`
 * or `global`; `bucket` is a day `YYYY-MM-DD` (company time zone; UTC for `global`) or a minute
 * `YYYY-MM-DDTHH:MM` (UTC). `company_id` is null only for `global`, the one deployment-wide row.
 */
export const aiCounters = pgTable(
  "ai_counters",
  {
    scope: text("scope").notNull(),
    bucket: text("bucket").notNull(),
    kind: text("kind").notNull(),
    companyId: text("company_id").references(() => companies.id),
    count: integer("count").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.bucket, t.kind] }), index("ai_counters_updated").on(t.updatedAt)],
);

/**
 * One row per AI request (and per quota refusal). Codes and counts only: no column holds a
 * question, a transcript, a reply, a file name or an amount.
 */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: ["vision", "stt", "chat"] }).notNull(),
    feature: text("feature", { enum: ["close_photo", "close_voice", "assistant", "assistant_voice", "explain", "msl_photo"] }).notNull(),
    provider: text("provider"),
    model: text("model"),
    outcome: text("outcome", {
      enum: ["ok", "invalid_output", "timeout", "rate_limited", "provider_error", "bad_request", "rejected"],
    }).notNull(),
    attempts: integer("attempts").notNull(),
    fallback: boolean("fallback").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    topic: text("topic"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_usage_company_created").on(t.companyId, t.createdAt), index("ai_usage_created").on(t.createdAt)],
);

/**
 * A private photo (plan 3): a JPEG the server encoded, kept in the file store under `storage_key`.
 * `user_id` is the rep who took it. A return photo is linked to its close by `close_id` and the
 * return's position (`return_pos`), because `saveClose` replaces the return rows on every save.
 * `deleted_at` marks a soft delete; the sweep removes the bytes and then the row.
 */
export const files = pgTable(
  "files",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: ["report", "return"] }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    storageKey: text("storage_key").notNull().unique(),
    bytes: integer("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    closeId: text("close_id").references(() => dailyCloses.id),
    returnPos: integer("return_pos"),
    attachedAt: timestamp("attached_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Failed attempts to remove the stored object; the sweep leaves a row alone after 5 (R70). */
    sweepAttempts: integer("sweep_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("files_company_user_date").on(t.companyId, t.userId, t.date),
    index("files_close").on(t.closeId),
    // The sweep's candidates: soft-deleted or unattached rows it has not given up on (R70).
    index("files_sweep_loose")
      .on(t.createdAt)
      .where(sql`${t.sweepAttempts} < 5 and (${t.deletedAt} is not null or ${t.attachedAt} is null)`),
    // Retention by kind and date, for rows it has not given up on: serves the sweep's positive
    // "kind = … and date < cutoff" branch (`pastRetention` in files.ts) without a full scan.
    index("files_sweep_retention").on(t.kind, t.date).where(sql`${t.sweepAttempts} < 5`),
  ],
);

/**
 * A receipt for a close draft read by AI (plan 3, decision 3). It holds no extracted value: the
 * values live in the rep's browser. When the rep confirms his close with the receipt's id, the
 * close is stamped `photo` or `voice` (once; `used_at`), and a photo receipt's report photo is
 * attached to it. A receipt is valid for 24 hours, for its own company, rep and date only.
 * `file_id` is set null when the photo is swept (R28).
 */
export const aiDrafts = pgTable(
  "ai_drafts",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    date: date("date", { mode: "string" }).notNull(),
    source: text("source", { enum: ["photo", "voice"] }).notNull(),
    fileId: text("file_id").references(() => files.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("ai_drafts_company_user_date").on(t.companyId, t.userId, t.date), index("ai_drafts_expires").on(t.expiresAt)],
);

/**
 * Report item names the photo reader could not place on a line (plan 4 D3), for the admin's mapping
 * screen. Written when a rep confirms a close read from a report photo: the NAME only, normalised to
 * `name_key` (one row per company and name), how many confirmed closes had it and when it was last
 * seen. Never a quantity, a value, the rep or the close. `status`: `open` (listed), `ignored` (the
 * admin said it is not a line), `mapped` (the admin added it as a label of `line_code`).
 */
export const aiUnmatchedItems = pgTable(
  "ai_unmatched_items",
  {
    id: id(),
    companyId: companyId(),
    nameKey: text("name_key").notNull(),
    name: text("name").notNull(),
    seenCount: integer("seen_count").notNull().default(1),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status", { enum: ["open", "ignored", "mapped"] }).notNull().default("open"),
    lineCode: text("line_code"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ai_unmatched_items_company_key").on(t.companyId, t.nameKey), index("ai_unmatched_items_company_status").on(t.companyId, t.status, t.lastSeenAt)],
);

/**
 * The assistant conversation of one rep (plan 3, decision 7): one rolling conversation, his rows
 * only, kept 30 days. Admins and supervisors never read it. `verdict` is set on assistant rows;
 * `citations` hold the document title and section label from our own data, never from a reply.
 */
export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    text: text("text").notNull(),
    verdict: text("verdict", { enum: ["answer", "not_in_documents", "unverified_numbers", "no_answer", "unavailable"] }),
    citations: jsonb("citations").$type<{ title: string; label: string }[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("assistant_messages_company_user_created").on(t.companyId, t.userId, t.createdAt),
    // The retention sweep's scan (system maintenance, across companies).
    index("assistant_messages_created").on(t.createdAt),
  ],
);

/**
 * The one-time `/setup` page's wrong-token counter: a single global row (`id` = 1). Every try
 * reserves one of five in a conditional UPDATE; five wrong tries in 15 minutes lock the page for
 * 15 minutes. Holds counts and times only, never a token.
 */
export const setupAttempts = pgTable(
  "setup_attempts",
  {
    id: integer("id").primaryKey(),
    failures: integer("failures").notNull().default(0),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [check("setup_attempts_single_row", sql`${t.id} = 1`)],
);

/**
 * One row per close the rep's phone sent with a client-generated key (plan 4 C2, offline close):
 * a retry of the same key, after a lost answer or from both the page and the service worker, is
 * recognised and never applied twice. Written in the close's own transaction, only once the close
 * passed validation. Holds the key and the day only; no figures.
 */
export const closeSubmissions = pgTable(
  "close_submissions",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    key: text("key").notNull(),
    closeDate: date("close_date", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("close_submissions_user_key").on(t.userId, t.key), index("close_submissions_created").on(t.createdAt)],
);

/**
 * A browser's web push subscription (plan 4 C3), per user and device. `endpoint` is the push
 * service URL the browser gave (unique: a phone handed to another rep follows whoever subscribed
 * last); `p256dh` and `auth` are the browser's public encryption keys. A subscription the push
 * service reports gone (404/410) is deleted.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint").on(t.endpoint), index("push_subscriptions_user").on(t.companyId, t.userId)],
);

/** Which notifications a user wants (no row: all on; nothing is sent without a subscription). */
export const pushPrefs = pgTable("push_prefs", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id),
  companyId: companyId(),
  closeReminder: boolean("close_reminder").notNull().default(true),
  teamAlert: boolean("team_alert").notNull().default(true),
  morningBrief: boolean("morning_brief").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One applied "TDP by SKU" file of a company (MSL coaching). The newest applied file is the active
 * one (`active`, at most one per company); older ones stay for the route trend. A refused file is
 * never written: the upload card shows its row report instead.
 */
export const mslBatches = pgTable(
  "msl_batches",
  {
    id: id(),
    companyId: companyId(),
    periodFrom: date("period_from", { mode: "string" }),
    periodTo: date("period_to", { mode: "string" }),
    fileName: text("file_name").notNull(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    rowCount: integer("row_count").notNull().default(0),
    outletCount: integer("outlet_count").notNull().default(0),
    mslCount: integer("msl_count").notNull().default(0),
    compliantCount: integer("compliant_count").notNull().default(0),
    /** The overall TDP% the file itself states (row 1), in hundredths; for display only. */
    fileTdpH: integer("file_tdp_h"),
    active: boolean("active").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("msl_batches_company_created").on(t.companyId, t.createdAt),
    uniqueIndex("msl_batches_one_active").on(t.companyId).where(sql`${t.active}`),
  ],
);

/** One outlet × SKU row of a TDP file. `category` is what the file says (growth columns) or the description guess. */
export const mslOutletSkus = pgTable(
  "msl_outlet_skus",
  {
    id: id(),
    companyId: companyId(),
    batchId: text("batch_id")
      .notNull()
      .references(() => mslBatches.id, { onDelete: "cascade" }),
    route: text("route"),
    outletId: text("outlet_id").notNull(),
    outletName: text("outlet_name"),
    outletNameAr: text("outlet_name_ar"),
    segment: text("segment"),
    channel: text("channel"),
    skuCode: text("sku_code").notNull(),
    description: text("description"),
    category: text("category", { enum: ["csd", "water", "lrb"] }),
    categorySource: text("category_source", { enum: ["growth", "description"] }),
    msl: boolean("msl").notNull(),
    /** null for a non-MSL row. */
    compliant: boolean("compliant"),
    volume: doublePrecision("volume"),
  },
  (t) => [
    uniqueIndex("msl_outlet_skus_batch_outlet_sku").on(t.batchId, t.outletId, t.skuCode),
    index("msl_outlet_skus_company_batch_sku").on(t.companyId, t.batchId, t.skuCode),
  ],
);

/** The admin's category for a SKU the file does not categorise (or categorises wrongly by description). */
export const mslSkuCategories = pgTable(
  "msl_sku_categories",
  {
    companyId: companyId(),
    skuCode: text("sku_code").notNull(),
    category: text("category", { enum: ["csd", "water", "lrb"] }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.skuCode] })],
);

/** The company's required TDP, in hundredths of a percent (9500 = 95%), optionally per category. */
export const mslSettings = pgTable(
  "msl_settings",
  {
    companyId: text("company_id")
      .primaryKey()
      .references(() => companies.id),
    requiredBp: integer("required_bp").notNull().default(9500),
    csdBp: integer("csd_bp"),
    waterBp: integer("water_bp"),
    lrbBp: integer("lrb_bp"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("msl_settings_required_range", sql`${t.requiredBp} between 0 and 10000`),
    check(
      "msl_settings_category_range",
      sql`coalesce(${t.csdBp}, 0) between 0 and 10000 and coalesce(${t.waterBp}, 0) between 0 and 10000 and coalesce(${t.lrbBp}, 0) between 0 and 10000`,
    ),
  ],
);

/**
 * One confirmed MSI review by a rep at a customer: the counts before, what was recommended and what
 * he marked sold. Codes and counts only; no photo (the photo is deleted once read).
 */
export const mslVisits = pgTable(
  "msl_visits",
  {
    id: id(),
    companyId: companyId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    visitDate: date("visit_date", { mode: "string" }).notNull(),
    customerCode: text("customer_code"),
    customerName: text("customer_name"),
    source: text("source", { enum: ["photo", "manual"] }).notNull(),
    targetTotal: integer("target_total"),
    actualTotal: integer("actual_total"),
    requiredBp: integer("required_bp").notNull(),
    needed: integer("needed").notNull().default(0),
    categories: jsonb("categories")
      .$type<{ category: string | null; target: number | null; actual: number | null; needed: number }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    recommended: jsonb("recommended").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    sold: jsonb("sold").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Of `sold`, the codes that were on the remaining MSL list (each adds one to the actual count). */
    soldMsl: integer("sold_msl").notNull().default(0),
    ...stamps(),
  },
  (t) => [index("msl_visits_company_date").on(t.companyId, t.visitDate), index("msl_visits_company_user_date").on(t.companyId, t.userId, t.visitDate)],
);

/**
 * Server errors for the owner's health page (plan 4 F). One row per error group and UTC hour:
 * where (`source`, a route pattern without ids or query), what (`error_class`, a scrubbed and
 * truncated `message`), how often (`count`) and when (`first_seen_at`, `last_seen_at`). Never a
 * request body, a photo, a name or a figure. `company_id` is set when the caller's company is
 * known. `alerted_at`: when an alert email named this group.
 */
export const errorLog = pgTable(
  "error_log",
  {
    id: id(),
    companyId: text("company_id").references(() => companies.id),
    fingerprint: text("fingerprint").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    source: text("source", { enum: ["render", "action", "route", "cron", "ai", "job"] }).notNull(),
    route: text("route").notNull(),
    errorClass: text("error_class").notNull(),
    message: text("message").notNull(),
    count: integer("count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("error_log_fingerprint_hour").on(t.fingerprint, t.hour),
    index("error_log_last_seen").on(t.lastSeenAt),
    index("error_log_company_last_seen").on(t.companyId, t.lastSeenAt),
  ],
);

/**
 * Platform state of the operations jobs, a single row (`id` = 1): the last daily job run (time,
 * whether it finished, its counts) and the last alert email (at most one per hour).
 */
export const opsState = pgTable(
  "ops_state",
  {
    id: integer("id").primaryKey(),
    lastCronAt: timestamp("last_cron_at", { withTimezone: true }),
    lastCronOk: boolean("last_cron_ok"),
    lastCronResult: jsonb("last_cron_result").$type<Record<string, unknown>>(),
    lastAlertAt: timestamp("last_alert_at", { withTimezone: true }),
  },
  (t) => [check("ops_state_single_row", sql`${t.id} = 1`)],
);

/**
 * A company's retention choices (plan 4 F); no row = the defaults. `draft_days`: report photos read
 * for a close and AI draft receipts (1 to 30, default 14); `usage_days`: the AI usage log (7 to 90,
 * default 90); `error_days`: this company's rows of the error log (7 to 30, default 30).
 */
export const retentionSettings = pgTable(
  "retention_settings",
  {
    companyId: text("company_id")
      .primaryKey()
      .references(() => companies.id),
    draftDays: integer("draft_days").notNull().default(14),
    usageDays: integer("usage_days").notNull().default(90),
    errorDays: integer("error_days").notNull().default(30),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("retention_settings_draft_days", sql`${t.draftDays} between 1 and 30`),
    check("retention_settings_usage_days", sql`${t.usageDays} between 7 and 90`),
    check("retention_settings_error_days", sql`${t.errorDays} between 7 and 30`),
  ],
);

/**
 * Who did what to an account (plan 4 F): sign out everywhere, disable, enable, delete personal data,
 * retention change. Ids and codes only (no name, no login); `actor_id` and `target_user_id` are
 * plain text so an erased or removed user never breaks the log.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    companyId: companyId(),
    actorId: text("actor_id").notNull(),
    actorRole: text("actor_role", { enum: ["rep", "supervisor", "admin", "owner"] }).notNull(),
    action: text("action", { enum: ["sign_out_everywhere", "disable", "enable", "new_link", "erase_personal_data", "retention_change"] }).notNull(),
    targetUserId: text("target_user_id"),
    detail: jsonb("detail").$type<Record<string, string | number | boolean | null>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_company_created").on(t.companyId, t.createdAt)],
);
