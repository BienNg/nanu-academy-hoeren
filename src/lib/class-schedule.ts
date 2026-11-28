/**
 * Class timetable: where a class meets, on which weekdays, which level began
 * on which date, and the dates without class. One class day is one Lektion,
 * so the next Lektion follows from those alone.
 */

export const CLASS_FORMATS = ["online_de", "online_vn", "offline_saigon", "offline_hanoi"] as const;
export type ClassFormat = (typeof CLASS_FORMATS)[number];

export const CLASS_FORMAT_LABEL: Record<ClassFormat, string> = {
  online_de: "Online · Germany",
  online_vn: "Online · Vietnam",
  offline_saigon: "Offline · Saigon",
  offline_hanoi: "Offline · Hanoi",
};

/** "Today" is the class's local day: German time for classes held from Germany. */
export const CLASS_FORMAT_TIME_ZONE: Record<ClassFormat, string> = {
  online_de: "Europe/Berlin",
  online_vn: "Asia/Ho_Chi_Minh",
  offline_saigon: "Asia/Ho_Chi_Minh",
  offline_hanoi: "Asia/Ho_Chi_Minh",
};

export function normalizeClassName(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

/** Case-insensitive grouping key. An empty key means the student has no class. */
export function classKey(value: string | null | undefined): string {
  return normalizeClassName(value ?? "").toLocaleLowerCase("vi");
}

/** ISO weekdays, 1 = Monday … 7 = Sunday. */
export const CLASS_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const CLASS_WEEKDAY_LABEL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const MAX_LEVELS = 24;
const MAX_SKIPPED = 300;

/** One class day of the week and its local start time. */
export type ClassSlot = {
  /** ISO weekday, 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** "HH:MM" in the class's time zone. Null: the session ends at 23:59. */
  start: string | null;
};

export type ClassLevelStart = {
  /** Level slug from chapters.json, e.g. "a1-2". */
  level: string;
  /** First class day of this level, "YYYY-MM-DD". */
  startedOn: string;
  /** Last class day (Notion's End). No session of this level falls after it. */
  endsOn?: string | null;
  /** This level's class days. Empty or unset: the class's `weekdays` and `sessionStart`. */
  slots?: ClassSlot[];
  /** Session length of this level. Unset: the class's `sessionMinutes`. */
  minutes?: number | null;
};

/** "notion" when the daily Notion sync owns the row; the admin editor is then read-only. */
export type ClassScheduleSource = "notion";

export type ClassScheduleFields = {
  format: ClassFormat | null;
  weekdays: number[];
  /** Oldest first. */
  levels: ClassLevelStart[];
  /** Days without class (holidays, cancelled lessons), oldest first. */
  skippedDates: string[];
  /** Local start time "HH:MM" in the class's time zone. Unset: sessions end at 23:59. */
  sessionStart?: string | null;
  /** Session length in minutes. Unset: DEFAULT_SESSION_MINUTES. */
  sessionMinutes?: number | null;
};

export const DEFAULT_SESSION_MINUTES = 90;
export const SESSION_MINUTES_MIN = 15;
export const SESSION_MINUTES_MAX = 480;

/** "19:30" (24-hour clock). Seconds from Postgres `time` are dropped by `readSessionStart`. */
export function isSessionStart(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** Postgres `time` comes back as "19:30:00". */
export function readSessionStart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const short = value.slice(0, 5);
  return isSessionStart(short) ? short : null;
}

export function readSessionMinutes(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= SESSION_MINUTES_MIN &&
    value <= SESSION_MINUTES_MAX
    ? value
    : null;
}

export type ClassSchedule = ClassScheduleFields & {
  classKey: string;
  className: string;
  updatedAt: string | null;
  source?: ClassScheduleSource | null;
};

export function isClassFormat(value: unknown): value is ClassFormat {
  return typeof value === "string" && (CLASS_FORMATS as readonly string[]).includes(value);
}

/** One stored level entry, or null. Slots are deduplicated by weekday (earliest start wins) and sorted. */
export function readClassLevel(item: unknown): ClassLevelStart | null {
  if (!item || typeof item !== "object") return null;
  const raw = item as Record<string, unknown>;
  if (typeof raw.level !== "string" || !raw.level || !isScheduleDay(raw.startedOn)) return null;
  const entry: ClassLevelStart = { level: raw.level, startedOn: raw.startedOn };
  if (isScheduleDay(raw.endsOn) && raw.endsOn >= raw.startedOn) entry.endsOn = raw.endsOn;
  if (Array.isArray(raw.slots)) {
    const byDay = new Map<number, string | null>();
    for (const slot of raw.slots) {
      if (!slot || typeof slot !== "object") continue;
      const { weekday, start } = slot as Record<string, unknown>;
      if (!Number.isInteger(weekday) || (weekday as number) < 1 || (weekday as number) > 7) continue;
      const time = isSessionStart(start) ? start : null;
      const day = weekday as number;
      const known = byDay.get(day);
      if (!byDay.has(day) || (time && (!known || time < known))) byDay.set(day, time);
    }
    if (byDay.size > 0) {
      entry.slots = [...byDay].sort((a, b) => a[0] - b[0]).map(([weekday, start]) => ({ weekday, start }));
    }
  }
  const minutes = readSessionMinutes(raw.minutes);
  if (minutes) entry.minutes = minutes;
  return entry;
}

function sortedLevels(schedule: ClassScheduleFields): ClassLevelStart[] {
  return [...schedule.levels].sort((a, b) => a.startedOn.localeCompare(b.startedOn));
}

/** The level running on `day`: the latest one started on or before it, else the first. */
export function levelOn(schedule: ClassScheduleFields, day: string): ClassLevelStart | null {
  const levels = sortedLevels(schedule);
  return levels.filter((entry) => entry.startedOn <= day).at(-1) ?? levels[0] ?? null;
}

/** Class days and start times of one level: its own slots, else the class's weekdays. */
export function levelSlots(schedule: ClassScheduleFields, entry: ClassLevelStart | null): ClassSlot[] {
  if (entry?.slots && entry.slots.length > 0) return entry.slots;
  return [...schedule.weekdays].sort((a, b) => a - b).map((weekday) => ({ weekday, start: schedule.sessionStart ?? null }));
}

function levelWeekdays(schedule: ClassScheduleFields, entry: ClassLevelStart): Set<number> {
  return new Set(levelSlots(schedule, entry).map((slot) => slot.weekday));
}

/** Start time and length of the session on `day`. A null start means the session ends at 23:59. */
export function sessionTimeOn(schedule: ClassScheduleFields, day: string): { start: string | null; minutes: number } {
  const entry = levelOn(schedule, day);
  const slot = levelSlots(schedule, entry).find((item) => item.weekday === isoWeekday(day));
  return {
    start: slot?.start ?? null,
    minutes: entry?.minutes ?? schedule.sessionMinutes ?? DEFAULT_SESSION_MINUTES,
  };
}

/** A real calendar day as "YYYY-MM-DD". */
export function isScheduleDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function emptyClassSchedule(): ClassScheduleFields {
  return { format: null, weekdays: [], levels: [], skippedDates: [], sessionStart: null, sessionMinutes: null };
}

/** "21:00" for "19:30" plus 90 minutes, wrapping past midnight. */
export function sessionEndTime(start: string, minutes: number): string {
  const [hour, minute] = start.split(":").map(Number);
  const total = (hour * 60 + minute + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * Cleans untrusted input. Unknown levels, bad days, and duplicates are
 * dropped rather than rejected; `null` only for input that is not an object.
 */
export function normalizeClassSchedule(
  input: unknown,
  knownLevels: readonly string[],
): ClassScheduleFields | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const known = new Set(knownLevels);

  const weekdays = Array.isArray(raw.weekdays)
    ? [...new Set(raw.weekdays.filter((day): day is number => Number.isInteger(day) && day >= 1 && day <= 7))].sort(
        (a, b) => a - b,
      )
    : [];

  const levels: ClassLevelStart[] = [];
  const seenLevels = new Set<string>();
  for (const item of Array.isArray(raw.levels) ? raw.levels : []) {
    if (!item || typeof item !== "object") continue;
    const { level, startedOn } = item as Record<string, unknown>;
    if (typeof level !== "string" || !known.has(level) || seenLevels.has(level)) continue;
    if (!isScheduleDay(startedOn)) continue;
    seenLevels.add(level);
    levels.push({ level, startedOn });
  }
  levels.sort((a, b) => a.startedOn.localeCompare(b.startedOn));

  const skippedDates = Array.isArray(raw.skippedDates)
    ? [...new Set(raw.skippedDates.filter(isScheduleDay))].sort()
    : [];

  const sessionStart = isSessionStart(raw.sessionStart) ? raw.sessionStart : null;
  return {
    format: isClassFormat(raw.format) ? raw.format : null,
    weekdays,
    levels: levels.slice(-MAX_LEVELS),
    skippedDates: skippedDates.slice(-MAX_SKIPPED),
    sessionStart,
    // A length without a start time means nothing, so it is dropped.
    sessionMinutes: sessionStart ? readSessionMinutes(raw.sessionMinutes) : null,
  };
}

export function scheduleToday(format: ClassFormat | null, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: CLASS_FORMAT_TIME_ZONE[format ?? "online_vn"],
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function addScheduleDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function isoWeekday(day: string): number {
  return ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

/** "Thu 15.10.2026" */
export function formatScheduleDay(day: string): string {
  const [year, month, date] = day.split("-");
  return `${CLASS_WEEKDAY_LABEL[isoWeekday(day) - 1]} ${date}.${month}.${year}`;
}

export type ClassProgress =
  | { kind: "no-levels" }
  | { kind: "no-weekdays"; level: string; startedOn: string }
  | { kind: "upcoming"; level: string; startsOn: string }
  | {
      kind: "running";
      level: string;
      startedOn: string;
      /** The Lektion of the next class day (today's if there is class today). */
      lektion: number;
      total: number;
      nextOn: string;
      /** Day of the level's last Lektion. */
      endsOn: string;
    }
  | {
      kind: "finished";
      level: string;
      startedOn: string;
      total: number;
      finishedOn: string;
      /** Next level in catalog order, if any. */
      nextLevel: string | null;
    };

/** Safety stop: ~14 years of days. Weekdays are never empty here, so it is never reached. */
const MAX_SCAN_DAYS = 5000;

function levelLektionen(levelOrder: readonly { slug: string; lektionen: number }[], level: string): number {
  return Math.max(1, levelOrder.find((entry) => entry.slug === level)?.lektionen ?? 20);
}

/**
 * The class days of one level, oldest first: one Lektion per class day from
 * its start date, skipping days without class, until the level's last Lektion
 * or its end date, whichever comes first.
 * `classProgress` and `classSessionDays` both count with this, so they agree.
 */
function* lektionDays(
  weekdays: ReadonlySet<number>,
  skipped: ReadonlySet<string>,
  startedOn: string,
  total: number,
  endsOn: string | null | undefined,
): Generator<{ day: string; lektion: number }> {
  let held = 0;
  let day = startedOn;
  for (let step = 0; step < MAX_SCAN_DAYS && held < total; step++, day = addScheduleDays(day, 1)) {
    if (endsOn && day > endsOn) return;
    if (!weekdays.has(isoWeekday(day)) || skipped.has(day)) continue;
    held += 1;
    yield { day, lektion: held };
  }
}

export type ClassSessionDay = {
  /** "YYYY-MM-DD" in the class's time zone. */
  day: string;
  level: string;
  lektion: number;
};

/**
 * Every class session from `from` to `to` (inclusive), oldest first. A level's
 * sessions stop at its last Lektion or when the next level starts, whichever
 * comes first. Sessions are never stored: this is the list.
 */
export function classSessionDays(
  schedule: ClassScheduleFields,
  levelOrder: readonly { slug: string; lektionen: number }[],
  from: string,
  to: string,
): ClassSessionDay[] {
  if (from > to) return [];
  const skipped = new Set(schedule.skippedDates);
  const levels = sortedLevels(schedule);
  const sessions: ClassSessionDay[] = [];
  levels.forEach((entry, index) => {
    if (entry.startedOn > to) return;
    const weekdays = levelWeekdays(schedule, entry);
    if (weekdays.size === 0) return;
    const nextStart = levels[index + 1]?.startedOn ?? null;
    const total = levelLektionen(levelOrder, entry.level);
    for (const held of lektionDays(weekdays, skipped, entry.startedOn, total, entry.endsOn)) {
      if (held.day > to || (nextStart && held.day >= nextStart)) break;
      if (held.day >= from) sessions.push({ day: held.day, level: entry.level, lektion: held.lektion });
    }
  });
  return sessions;
}

/**
 * The level that started most recently (on or before today) sets the pace.
 * Class days from its start date count up from Lektion 1; days before today
 * are done, so on a class day the next Lektion is today's.
 */
export function classProgress(
  schedule: ClassScheduleFields,
  levelOrder: readonly { slug: string; lektionen: number }[],
  today: string,
): ClassProgress {
  const levels = sortedLevels(schedule);
  if (levels.length === 0) return { kind: "no-levels" };
  const started = levels.filter((entry) => entry.startedOn <= today);
  const current = started.at(-1);
  if (!current) return { kind: "upcoming", level: levels[0].level, startsOn: levels[0].startedOn };

  const weekdays = levelWeekdays(schedule, current);
  if (weekdays.size === 0) {
    return { kind: "no-weekdays", level: current.level, startedOn: current.startedOn };
  }

  const index = levelOrder.findIndex((entry) => entry.slug === current.level);
  const total = levelLektionen(levelOrder, current.level);
  const skipped = new Set(schedule.skippedDates);

  let done = 0;
  let nextOn: string | null = null;
  let day = current.startedOn;
  for (const held of lektionDays(weekdays, skipped, current.startedOn, total, current.endsOn)) {
    day = held.day;
    if (day < today) {
      done += 1;
    } else if (!nextOn) {
      nextOn = day;
    }
  }

  if (!nextOn) {
    return {
      kind: "finished",
      level: current.level,
      startedOn: current.startedOn,
      total,
      finishedOn: day,
      nextLevel: index >= 0 ? (levelOrder[index + 1]?.slug ?? null) : null,
    };
  }
  return {
    kind: "running",
    level: current.level,
    startedOn: current.startedOn,
    lektion: done + 1,
    total,
    nextOn,
    endsOn: day,
  };
}

/** A class whose level ended this many days ago or less, with no next level, still asks for dates. */
export const FINISHED_GRACE_DAYS = 14;

export type ClassDateGap = "no-schedule" | "no-levels" | "no-weekdays" | "no-next-level";

export type ClassCalendarState =
  | { kind: "needs-dates"; gap: ClassDateGap; progress: ClassProgress | null }
  | {
      kind: "active";
      progress: Extract<ClassProgress, { kind: "running" | "upcoming" | "finished" }>;
      /** Set when the current level is done and the next one already has a start date. */
      nextStart: ClassLevelStart | null;
    }
  | { kind: "finished"; progress: Extract<ClassProgress, { kind: "finished" }> };

/** Where a class stands on the admin calendar, and which dates it is missing. */
export function classCalendarState(
  schedule: ClassScheduleFields | null,
  levelOrder: readonly { slug: string; lektionen: number }[],
  today: string,
): ClassCalendarState {
  if (!schedule) return { kind: "needs-dates", gap: "no-schedule", progress: null };
  const progress = classProgress(schedule, levelOrder, today);
  if (progress.kind === "no-levels") return { kind: "needs-dates", gap: "no-levels", progress };
  if (progress.kind === "no-weekdays") return { kind: "needs-dates", gap: "no-weekdays", progress };
  if (progress.kind !== "finished") return { kind: "active", progress, nextStart: null };
  const nextStart = schedule.levels.find((entry) => entry.startedOn > today) ?? null;
  if (nextStart) return { kind: "active", progress, nextStart };
  if (progress.finishedOn >= addScheduleDays(today, -FINISHED_GRACE_DAYS)) {
    return { kind: "needs-dates", gap: "no-next-level", progress };
  }
  return { kind: "finished", progress };
}
