import { unstable_cache } from "next/cache";
import { getSupabaseAdmin } from "@/lib/progress-store";
import {
  isClassFormat,
  isScheduleDay,
  readClassLevel,
  readSessionMinutes,
  readSessionStart,
  type ClassLevelStart,
  type ClassSchedule,
} from "@/lib/class-schedule";

const TABLE = "class_schedules";

const COLUMNS = "class_key, class_name, format, weekdays, levels, skipped_dates, updated_at";
/** Session time columns come from a later run of class_schedules.sql. Older tables fall back to COLUMNS. */
const COLUMNS_WITH_TIME = `${COLUMNS}, session_start, session_minutes`;
/** `source` comes from supabase/notion_sync.sql. */
const COLUMNS_WITH_SOURCE = `${COLUMNS_WITH_TIME}, source`;
const COLUMN_VARIANTS = [COLUMNS_WITH_SOURCE, COLUMNS_WITH_TIME, COLUMNS];

type ClassScheduleRow = {
  class_key?: unknown;
  class_name?: unknown;
  format?: unknown;
  weekdays?: unknown;
  levels?: unknown;
  skipped_dates?: unknown;
  updated_at?: unknown;
  session_start?: unknown;
  session_minutes?: unknown;
  source?: unknown;
};

function missingTimeColumns(message: string): boolean {
  return /session_start|session_minutes/i.test(message);
}

function missingSourceColumn(message: string): boolean {
  return /\bsource\b/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function classScheduleFromRow(row: ClassScheduleRow): ClassSchedule | null {
  if (typeof row.class_key !== "string" || !row.class_key) return null;
  const levels: ClassLevelStart[] = [];
  for (const item of Array.isArray(row.levels) ? row.levels : []) {
    const entry = readClassLevel(item);
    if (entry) levels.push(entry);
  }
  return {
    classKey: row.class_key,
    className: typeof row.class_name === "string" ? row.class_name : row.class_key,
    format: isClassFormat(row.format) ? row.format : null,
    weekdays: Array.isArray(row.weekdays)
      ? row.weekdays.filter((day): day is number => Number.isInteger(day) && day >= 1 && day <= 7)
      : [],
    levels: levels.sort((a, b) => a.startedOn.localeCompare(b.startedOn)),
    skippedDates: Array.isArray(row.skipped_dates) ? row.skipped_dates.filter(isScheduleDay).sort() : [],
    sessionStart: readSessionStart(row.session_start),
    sessionMinutes: readSessionMinutes(row.session_minutes),
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    source: row.source === "notion" ? "notion" : null,
  };
}

function missingTable(message: string): boolean {
  return /does not exist|schema cache|could not find/i.test(message);
}

/**
 * Rows for these class keys, or every row when `keys` is omitted. `null` means
 * the table could not be read. Up to about a kilobyte per class once Notion
 * levels carry their weekday slots.
 */
async function readClassScheduleRows(keys?: readonly string[]): Promise<ClassSchedule[] | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];
  if (keys && keys.length === 0) return [];
  let result: { data: ClassScheduleRow[] | null; error: { message: string } | null } = {
    data: null,
    error: null,
  };
  for (const columns of COLUMN_VARIANTS) {
    const query = supabase.from(TABLE).select(columns);
    result = await (keys ? query.in("class_key", [...keys]) : query.limit(1000)).returns<ClassScheduleRow[]>();
    if (!result.error) break;
    if (!missingSourceColumn(result.error.message) && !missingTimeColumns(result.error.message)) break;
  }
  const { data, error } = result;
  if (error) {
    if (!missingTable(error.message)) console.error("Supabase listClassSchedules", error.message);
    return null;
  }
  const schedules: ClassSchedule[] = [];
  for (const row of data ?? []) {
    const schedule = classScheduleFromRow(row);
    if (schedule) schedules.push(schedule);
  }
  return schedules;
}

export function listClassSchedules(): Promise<ClassSchedule[] | null> {
  return readClassScheduleRows();
}

/** Only the classes the Notion sync touches. */
export function readClassSchedules(keys: readonly string[]): Promise<ClassSchedule[] | null> {
  return readClassScheduleRows(keys);
}

/** True when the Notion sync owns this class. One tiny read, for the admin save action only. */
export async function isNotionClassSchedule(key: string): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;
  const { data, error } = await supabase.from(TABLE).select("source").eq("class_key", key).maybeSingle();
  if (error) return false;
  return (data as { source?: unknown } | null)?.source === "notion";
}

/**
 * One upsert for every class the Notion sync changed. Needs the `source`
 * column from supabase/notion_sync.sql.
 */
export async function upsertSyncedClassSchedules(
  schedules: readonly Omit<ClassSchedule, "updatedAt">[],
): Promise<void> {
  if (schedules.length === 0) return;
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Cloud progress is not configured.");
  const now = new Date().toISOString();
  const { error } = await supabase.from(TABLE).upsert(
    schedules.map((schedule) => ({
      class_key: schedule.classKey,
      class_name: schedule.className,
      format: schedule.format,
      weekdays: schedule.weekdays,
      levels: schedule.levels,
      skipped_dates: schedule.skippedDates,
      session_start: schedule.sessionStart ?? null,
      session_minutes: schedule.sessionStart ? (schedule.sessionMinutes ?? null) : null,
      source: "notion",
      updated_at: now,
    })),
    { onConflict: "class_key" },
  );
  if (error) {
    if (missingSourceColumn(error.message) || missingTable(error.message)) {
      throw new Error("Run supabase/class_schedules.sql and supabase/notion_sync.sql once.");
    }
    throw new Error(`Could not save the synced schedules (${error.message}).`);
  }
}

export async function upsertClassSchedule(
  schedule: Omit<ClassSchedule, "updatedAt">,
): Promise<ClassSchedule> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Cloud progress is not configured.");
  const base = {
    class_key: schedule.classKey,
    class_name: schedule.className,
    format: schedule.format,
    weekdays: schedule.weekdays,
    levels: schedule.levels,
    skipped_dates: schedule.skippedDates,
    updated_at: new Date().toISOString(),
  };
  const sessionStart = schedule.sessionStart ?? null;
  let result: { data: ClassScheduleRow | null; error: { message: string } | null } = await supabase
    .from(TABLE)
    .upsert(
      { ...base, session_start: sessionStart, session_minutes: sessionStart ? (schedule.sessionMinutes ?? null) : null },
      { onConflict: "class_key" },
    )
    .select(COLUMNS_WITH_TIME)
    .single();
  if (result.error && missingTimeColumns(result.error.message)) {
    if (sessionStart) {
      throw new Error("Session times are not set up yet. Run supabase/class_schedules.sql again.");
    }
    result = await supabase.from(TABLE).upsert(base, { onConflict: "class_key" }).select(COLUMNS).single();
  }
  const { data, error } = result;
  if (error || !data) {
    if (error && missingTable(error.message)) {
      throw new Error("Class schedules are not set up yet. Run supabase/class_schedules.sql once.");
    }
    throw new Error(error?.message ?? "Could not save the class schedule.");
  }
  const saved = classScheduleFromRow(data);
  if (!saved) throw new Error("Could not read the saved class schedule.");
  return saved;
}

export const CLASS_SCHEDULES_TAG = "class-schedules";

/**
 * All schedules, cached for an hour. Learner pages read this on every Home
 * load, so it must not hit the database each time. Saving a schedule calls
 * `updateTag(CLASS_SCHEDULES_TAG)`. `null` (table missing) is cached too.
 */
const cachedClassSchedules = unstable_cache(() => listClassSchedules(), [CLASS_SCHEDULES_TAG], {
  revalidate: 60 * 60,
  tags: [CLASS_SCHEDULES_TAG],
});

export function listCachedClassSchedules(): Promise<ClassSchedule[] | null> {
  return cachedClassSchedules();
}
