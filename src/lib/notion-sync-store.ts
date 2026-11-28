import { unstable_cache } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addScheduleDays, classKey, scheduleToday, type ClassSchedule } from "@/lib/class-schedule";
import { readClassSchedules, upsertSyncedClassSchedules } from "@/lib/class-schedule-store";
import {
  NOTION_LEVEL_SLUG,
  SYNC_GRACE_DAYS,
  paidStudents,
  planAccess,
  planClassSchedules,
  readClassPage,
  readPayment,
  readScheduleRow,
  readTeacher,
  teacherClasses,
  type AccessLine,
  type MoveLine,
  type NotionClassPage,
  type NotionTeacher,
  type SyncAccount,
  type SyncPending,
  type SyncRoster,
  type SyncWarning,
  type TeacherLine,
  type UnmatchedLine,
} from "@/lib/notion-sync";
import { getSupabaseAdmin, readClassName, readLevelAccess, readTeacherClasses } from "@/lib/progress-store";

/**
 * Notion → app class sync (decisions in the admin Classes page panel):
 * Klassen Datenbank pages in the window → class_schedules, Buchhaltung
 * payments → learner level access and class, Lehrer DB emails → teacher
 * classes. Runs from the daily cron and the admin "Sync from Notion" button.
 *
 * Cost per run: Notion about 6–10 requests (one class query, schedule rows and
 * payments in batches of 50 classes, the Lehrer DB). Supabase about 8–12:
 * sync state, the synced schedules, accounts and pre-unlocks by email in
 * chunks, then only the writes that changed something, and the report.
 */

const KLASSEN_DB = "f8e16934-f1a1-4800-bc35-840371275d40";
const SCHEDULE_DB = "423d233d-c6a1-8046-95d2-000b1b5b5c84";
const LEHRER_DB = "2fed233d-c6a1-80bd-92a5-000b18c5280e";
const BUCHHALTUNG_DB = "f7d851bd-f1a9-4661-993e-0daec4d2d5a6";

const NOTION_VERSION = "2025-09-03";
const RELATION_BATCH = 50;
const EMAIL_BATCH = 150;
const STATE_TABLE = "notion_sync_state";
const LIST_CAP = 300;

export const NOTION_SYNC_TAG = "notion-sync";

export type NotionSyncTrigger = "cron" | "manual";

export type NotionSyncReport = {
  at: string;
  trigger: NotionSyncTrigger;
  ok: boolean;
  error: string | null;
  /** Last run that finished, this one included. */
  lastSuccessAt: string | null;
  durationMs: number;
  /** Class codes and Notion pages in the window. */
  classes: number;
  pages: number;
  changedClasses: string[];
  added: AccessLine[];
  removed: AccessLine[];
  moved: MoveLine[];
  teachers: TeacherLine[];
  /** Paid in Notion, no app account with that email yet. */
  unmatched: UnmatchedLine[];
  warnings: SyncWarning[];
  notionRequests: number;
  databaseRequests: number;
};

export type NotionSyncResult = {
  report: NotionSyncReport;
  schedulesChanged: boolean;
  accessChanged: boolean;
};

type Counter = { notion: number; db: number };

class NotionError extends Error {}

function notionToken(): string | null {
  return process.env.NOTION_TOKEN?.trim() || null;
}

async function notionRequest(
  counter: Counter,
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = notionToken();
  if (!token) throw new NotionError("NOTION_TOKEN is not set.");
  for (let attempt = 0; attempt < 4; attempt++) {
    counter.notion += 1;
    const response = await fetch(`https://api.notion.com/v1/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    });
    if (response.status === 429 || response.status >= 500) {
      const wait = Number(response.headers.get("retry-after"));
      await new Promise((resolve) => setTimeout(resolve, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 1000 * (attempt + 1)));
      continue;
    }
    const json = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      throw new NotionError(`Notion ${response.status}: ${String(json.message ?? "request failed")}`);
    }
    return json;
  }
  throw new NotionError("Notion kept rate-limiting or failing. Try again later.");
}

/** Every page of a filtered data source query, with only the named properties. */
async function queryAll(
  counter: Counter,
  dataSource: string,
  filter: Record<string, unknown>,
  properties: readonly string[],
): Promise<Record<string, unknown>[]> {
  const params = properties.map((name) => `filter_properties[]=${encodeURIComponent(name)}`).join("&");
  const results: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  do {
    const json = await notionRequest(counter, `data_sources/${dataSource}/query?${params}`, {
      page_size: 100,
      filter,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    results.push(...((json.results as Record<string, unknown>[] | undefined) ?? []));
    cursor = json.has_more === true && typeof json.next_cursor === "string" ? json.next_cursor : null;
  } while (cursor);
  return results;
}

/** Rows whose relation points at any of `ids`, in batches of RELATION_BATCH. */
async function queryByRelation(
  counter: Counter,
  dataSource: string,
  relation: string,
  ids: readonly string[],
  properties: readonly string[],
): Promise<Record<string, unknown>[]> {
  const seen = new Map<string, Record<string, unknown>>();
  for (let index = 0; index < ids.length; index += RELATION_BATCH) {
    const batch = ids.slice(index, index + RELATION_BATCH);
    const rows = await queryAll(
      counter,
      dataSource,
      { or: batch.map((id) => ({ property: relation, relation: { contains: id } })) },
      properties,
    );
    for (const row of rows) if (typeof row.id === "string") seen.set(row.id, row);
  }
  return [...seen.values()];
}

async function readNotionClasses(counter: Counter, today: string) {
  const since = addScheduleDays(today, -SYNC_GRACE_DAYS);
  return queryAll(
    counter,
    KLASSEN_DB,
    {
      and: [
        { property: "Archiv", checkbox: { equals: false } },
        { property: "1-1", checkbox: { equals: false } },
        { property: "Begin", date: { is_not_empty: true } },
        { or: Object.keys(NOTION_LEVEL_SLUG).map((level) => ({ property: "Level", select: { equals: level } })) },
        { or: [{ property: "End", date: { on_or_after: since } }, { property: "End", date: { is_empty: true } }] },
      ],
    },
    ["Name", "Level", "Begin", "End", "Location", "On|Off", "Dauer (Std)", "Lehrer", "changed class"],
  );
}

async function readNotionTeachers(counter: Counter): Promise<{ teachers: NotionTeacher[]; warnings: SyncWarning[] }> {
  const schema = await notionRequest(counter, `data_sources/${LEHRER_DB}`);
  const properties = (schema.properties ?? {}) as Record<string, { type?: string }>;
  const hasEmail = properties.Email?.type === "email";
  const rows = await queryAll(counter, LEHRER_DB, { property: "Name", title: { is_not_empty: true } }, hasEmail ? ["Name", "Email"] : ["Name"]);
  return {
    teachers: rows.flatMap((row) => readTeacher(row) ?? []),
    warnings: hasEmail
      ? []
      : [{ code: "", message: "The Lehrer DB has no Email property yet, so no teacher gets access." }],
  };
}

// ---------------------------------------------------------------------------
// Supabase

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

type SyncState = { rosters: Record<string, SyncRoster>; report: NotionSyncReport | null };

async function readState(supabase: SupabaseClient, counter: Counter): Promise<SyncState> {
  counter.db += 1;
  const { data, error } = await supabase.from(STATE_TABLE).select("key, value").in("key", ["rosters", "last_run"]);
  if (error) throw new Error(`Could not read the sync state (${error.message}). Run supabase/notion_sync.sql once.`);
  const state: SyncState = { rosters: {}, report: null };
  for (const row of (data ?? []) as { key?: unknown; value?: unknown }[]) {
    if (row.key === "rosters" && row.value && typeof row.value === "object") {
      state.rosters = row.value as Record<string, SyncRoster>;
    }
    if (row.key === "last_run" && row.value && typeof row.value === "object") {
      state.report = row.value as NotionSyncReport;
    }
  }
  return state;
}

async function writeState(
  supabase: SupabaseClient,
  counter: Counter,
  report: NotionSyncReport,
  rosters: Record<string, SyncRoster> | null,
): Promise<void> {
  counter.db += 1;
  const updatedAt = new Date().toISOString();
  const rows = [
    { key: "last_run", value: { ...report, databaseRequests: counter.db }, updated_at: updatedAt },
    ...(rosters ? [{ key: "rosters", value: rosters, updated_at: updatedAt }] : []),
  ];
  const { error } = await supabase.from(STATE_TABLE).upsert(rows, { onConflict: "key" });
  if (error) console.error("Supabase notion sync state", error.message);
}

async function readAccounts(supabase: SupabaseClient, counter: Counter, emails: readonly string[]): Promise<SyncAccount[]> {
  const accounts: SyncAccount[] = [];
  for (const batch of chunks(emails, EMAIL_BATCH)) {
    counter.db += 1;
    const { data, error } = await supabase
      .from("user_progress")
      .select("user_id, email, level_access, class_name, staff, teacher, teacher_classes, deleted_at")
      .in("email", batch);
    if (error) throw new Error(`Could not read accounts (${error.message}).`);
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      if (row.deleted_at || typeof row.user_id !== "string" || typeof row.email !== "string") continue;
      accounts.push({
        userId: row.user_id,
        email: row.email.trim().toLowerCase(),
        levelAccess: readLevelAccess(row.level_access),
        className: readClassName(row.class_name),
        staff: row.staff === true,
        teacher: row.teacher === true,
        teacherClasses: readTeacherClasses(row.teacher_classes),
      });
    }
  }
  return accounts;
}

async function readPending(supabase: SupabaseClient, counter: Counter, emails: readonly string[]): Promise<SyncPending[]> {
  const rows: SyncPending[] = [];
  for (const batch of chunks(emails, EMAIL_BATCH)) {
    counter.db += 1;
    const { data, error } = await supabase
      .from("pending_level_access")
      .select("email, level_access, class_name, role, teacher_classes")
      .in("email", batch);
    if (error) throw new Error(`Could not read pre-unlocks (${error.message}).`);
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      if (typeof row.email !== "string") continue;
      rows.push({
        email: row.email,
        levelAccess: readLevelAccess(row.level_access),
        className: readClassName(row.class_name),
        role: row.role === "staff" || row.role === "teacher" ? row.role : null,
        teacherClasses: readTeacherClasses(row.teacher_classes),
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Slack

function levelLabel(slug: string): string {
  return Object.entries(NOTION_LEVEL_SLUG).find(([, value]) => value === slug)?.[0] ?? slug;
}

function slackText(report: NotionSyncReport, newWarnings: readonly SyncWarning[]): string {
  if (!report.ok) return `Notion sync failed: ${report.error ?? "unknown error"}`;
  const lines = [
    `Notion sync: ${report.classes} classes, ${report.changedClasses.length} schedules changed, ${report.added.length} levels added, ${report.removed.length} removed.`,
  ];
  if (report.removed.length > 0) {
    lines.push("Removed:");
    for (const line of report.removed.slice(0, 15)) {
      lines.push(`• ${line.name || line.email} (${line.email}) · ${line.code} ${levelLabel(line.level)}`);
    }
  }
  if (newWarnings.length > 0) {
    lines.push("New warnings:");
    for (const warning of newWarnings.slice(0, 15)) lines.push(`• ${warning.message}`);
  }
  return lines.join("\n");
}

async function postSlack(text: string): Promise<void> {
  const url = process.env.SLACK_NEW_USER_WEBHOOK_URL?.trim();
  if (!url) return;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) console.error("Slack notion sync", response.status);
  } catch (error) {
    console.error("Slack notion sync", error);
  }
}

// ---------------------------------------------------------------------------
// Run

function emptyReport(trigger: NotionSyncTrigger, at: Date): NotionSyncReport {
  return {
    at: at.toISOString(),
    trigger,
    ok: false,
    error: null,
    lastSuccessAt: null,
    durationMs: 0,
    classes: 0,
    pages: 0,
    changedClasses: [],
    added: [],
    removed: [],
    moved: [],
    teachers: [],
    unmatched: [],
    warnings: [],
    notionRequests: 0,
    databaseRequests: 0,
  };
}

export async function runNotionSync(trigger: NotionSyncTrigger): Promise<NotionSyncResult> {
  const started = new Date();
  const counter: Counter = { notion: 0, db: 0 };
  const report = emptyReport(trigger, started);
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return { report: { ...report, error: "Cloud progress is not configured." }, schedulesChanged: false, accessChanged: false };
  }

  let previous: NotionSyncReport | null = null;
  try {
    if (!notionToken()) throw new NotionError("NOTION_TOKEN is not set.");
    const state = await readState(supabase, counter);
    previous = state.report;
    const today = scheduleToday(null, started);

    const pages: NotionClassPage[] = [];
    const warnings: SyncWarning[] = [];
    for (const raw of await readNotionClasses(counter, today)) {
      const page = readClassPage(raw);
      if ("id" in page) pages.push(page);
      else warnings.push(page);
    }
    const ids = pages.map((page) => page.id);
    const rows = (await queryByRelation(counter, SCHEDULE_DB, "Klasse", ids, ["Klasse", "ngày", "Start", "Zeitzone", "Lehrer DB"])).map(
      readScheduleRow,
    );
    const payments = (
      await queryByRelation(counter, BUCHHALTUNG_DB, "Class", ids, ["Class", "Customer", "Transaction Type", "Label", "Email Kunde", "Kunden Name"])
    ).map(readPayment);
    const lehrer = await readNotionTeachers(counter);

    const keys = [...new Set(pages.map((page) => classKey(page.code)))];
    counter.db += 1;
    const stored = await readClassSchedules(keys);
    if (!stored) throw new Error("Class schedules could not be read. Run supabase/class_schedules.sql once.");
    const planned = planClassSchedules({
      pages,
      rows,
      existing: new Map<string, ClassSchedule>(stored.map((schedule) => [schedule.classKey, schedule])),
      today,
    });
    const paid = paidStudents(pages, payments);
    const teachers = teacherClasses(pages, rows, lehrer.teachers);

    const emails = new Set<string>(teachers.byEmail.keys());
    for (const page of pages) {
      for (const email of paid.byPage.get(page.id)?.keys() ?? []) emails.add(email);
      for (const email of state.rosters[page.id]?.emails ?? []) emails.add(email);
    }
    const emailList = [...emails].sort();
    const accounts = await readAccounts(supabase, counter, emailList);
    const pending = await readPending(supabase, counter, emailList);
    const access = planAccess({
      pages,
      paid: paid.byPage,
      previous: state.rosters,
      teachers: teachers.byEmail,
      accounts,
      pending,
      today,
    });

    const changedSchedules = planned.schedules.filter((schedule) => planned.changed.includes(schedule.classKey));
    if (changedSchedules.length > 0) {
      counter.db += 1;
      await upsertSyncedClassSchedules(changedSchedules);
    }
    if (access.accountChanges.length > 0) {
      counter.db += 1;
      const { error } = await supabase.rpc("notion_apply_access", { p_changes: access.accountChanges });
      if (error) throw new Error(`Could not update accounts (${error.message}). Run supabase/notion_sync.sql once.`);
    }
    if (access.pendingUpserts.length > 0) {
      counter.db += 1;
      const now = new Date().toISOString();
      const { error } = await supabase.from("pending_level_access").upsert(
        access.pendingUpserts.map((row) => ({
          email: row.email,
          level_access: row.levelAccess,
          class_name: row.className,
          role: row.role,
          teacher_classes: row.teacherClasses,
          updated_at: now,
        })),
        { onConflict: "email" },
      );
      if (error) throw new Error(`Could not save pre-unlocks (${error.message}).`);
    }
    if (access.pendingDeletes.length > 0) {
      counter.db += 1;
      const { error } = await supabase.from("pending_level_access").delete().in("email", access.pendingDeletes);
      if (error) throw new Error(`Could not remove pre-unlocks (${error.message}).`);
    }

    const allWarnings = [...warnings, ...lehrer.warnings, ...planned.warnings, ...paid.warnings, ...teachers.warnings];
    const finished: NotionSyncReport = {
      ...report,
      ok: true,
      lastSuccessAt: started.toISOString(),
      durationMs: Date.now() - started.getTime(),
      classes: planned.schedules.length,
      pages: pages.length,
      changedClasses: planned.changed.map(
        (key) => planned.schedules.find((schedule) => schedule.classKey === key)?.className ?? key,
      ),
      added: access.added.slice(0, LIST_CAP),
      removed: access.removed.slice(0, LIST_CAP),
      moved: access.moved.slice(0, LIST_CAP),
      teachers: access.teachers.slice(0, LIST_CAP),
      unmatched: access.unmatched.slice(0, LIST_CAP),
      warnings: allWarnings.slice(0, LIST_CAP),
      notionRequests: counter.notion,
      databaseRequests: counter.db + 1,
    };
    await writeState(supabase, counter, finished, access.rosters);

    if (trigger === "cron") {
      const before = new Set((previous?.warnings ?? []).map((warning) => warning.message));
      const fresh = finished.warnings.filter((warning) => !before.has(warning.message));
      if (finished.removed.length > 0 || fresh.length > 0) await postSlack(slackText(finished, fresh));
    }
    return {
      report: finished,
      schedulesChanged: changedSchedules.length > 0,
      accessChanged:
        access.accountChanges.length > 0 || access.pendingUpserts.length > 0 || access.pendingDeletes.length > 0,
    };
  } catch (error) {
    const failed: NotionSyncReport = {
      ...report,
      error: error instanceof Error ? error.message : "The sync failed.",
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      durationMs: Date.now() - started.getTime(),
      notionRequests: counter.notion,
      databaseRequests: counter.db + 1,
    };
    console.error("notion sync", failed.error);
    await writeState(supabase, counter, failed, null);
    if (trigger === "cron") await postSlack(slackText(failed, []));
    return { report: failed, schedulesChanged: false, accessChanged: false };
  }
}

/** The last run, for the admin Classes page. One small read per hour per server, or after a sync. */
const cachedReport = unstable_cache(
  async (): Promise<NotionSyncReport | null> => {
    const supabase = getSupabaseAdmin();
    if (!supabase) return null;
    const { data, error } = await supabase.from(STATE_TABLE).select("value").eq("key", "last_run").maybeSingle();
    if (error || !data) return null;
    const value = (data as { value?: unknown }).value;
    return value && typeof value === "object" ? (value as NotionSyncReport) : null;
  },
  [NOTION_SYNC_TAG],
  { revalidate: 60 * 60, tags: [NOTION_SYNC_TAG] },
);

export function readNotionSyncReport(): Promise<NotionSyncReport | null> {
  return cachedReport();
}

export function isNotionSyncConfigured(): boolean {
  return Boolean(notionToken());
}
