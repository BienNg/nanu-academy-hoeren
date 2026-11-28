/**
 * Notion → app class sync, pure part: reads Notion page JSON, builds class
 * schedules, works out who paid for which half-level, and plans the access
 * changes. No network, no database, no clock (`today` is passed in).
 * notion-sync-store.ts does the reading and writing.
 */

import { isAdminUser } from "./admins";
import {
  addScheduleDays,
  classKey,
  isScheduleDay,
  readClassLevel,
  type ClassFormat,
  type ClassLevelStart,
  type ClassSchedule,
  type ClassSlot,
} from "./class-schedule";
import { normalizeGrantEmail } from "./progress";

/** Notion "Level" select → app level slug. Other levels (exam prep, Kommunikation …) are not synced. */
export const NOTION_LEVEL_SLUG: Readonly<Record<string, string>> = {
  "A1.1": "a1-1",
  "A1.2": "a1-2",
  "A2.1": "a2-1",
  "A2.2": "a2-2",
  "B1.1": "b1-1",
  "B1.2": "b1-2",
  "B2.1": "b2-1",
  "B2.2": "b2-2",
};

/** Klassen Datenbank "Location" → app format. */
const LOCATION_FORMAT: Readonly<Record<string, ClassFormat>> = {
  Hanoi: "offline_hanoi",
  Saigon: "offline_saigon",
  "Online DE": "online_de",
  "Online VN": "online_vn",
};

/** Schedule DB "ngày" → ISO weekday. */
const NGAY_WEEKDAY: Readonly<Record<string, number>> = { T2: 1, T3: 2, T4: 3, T5: 4, T6: 5, T7: 6, CN: 7 };

/** Standard session length when Dauer (Std) is empty. */
const DEFAULT_MINUTES = { online: 90, offline: 150 } as const;

/** Days after End that a class page is still read. */
export const SYNC_GRACE_DAYS = 14;

/** A page this old without an End is probably finished and forgotten. */
const STALE_BEGIN_DAYS = 365;

export type SyncWarning = { code: string; message: string };

export type NotionClassPage = {
  id: string;
  title: string;
  /** "G136" from "G136 - A1.1 (…)". */
  code: string;
  /** App slug, "a1-1". */
  level: string;
  begin: string;
  end: string | null;
  location: string | null;
  online: boolean | null;
  dauerHours: number | null;
  teacherIds: string[];
  changedClassIds: string[];
};

export type NotionScheduleRow = {
  classIds: string[];
  weekday: number | null;
  ngay: string | null;
  start: string | null;
  startText: string;
  zone: "Vietnam" | "Deutschland" | null;
  teacherIds: string[];
};

export type NotionPayment = {
  classIds: string[];
  customerIds: string[];
  income: boolean;
  expenditure: boolean;
  cancelled: boolean;
  email: string | null;
  name: string;
};

export type NotionTeacher = { id: string; name: string; email: string | null };

// ---------------------------------------------------------------------------
// Reading Notion page JSON

type RawProperty = Record<string, unknown> & { type?: string };
type RawPage = { id?: unknown; properties?: Record<string, RawProperty> };

function property(page: RawPage, name: string): RawProperty | undefined {
  return page.properties?.[name];
}

function richText(value: unknown): string {
  return Array.isArray(value)
    ? value.map((part) => (part && typeof part === "object" ? String((part as { plain_text?: unknown }).plain_text ?? "") : "")).join("")
    : "";
}

/** Title, rich text, select, email, or a string formula, as plain text. */
export function notionText(prop: RawProperty | undefined): string {
  if (!prop) return "";
  switch (prop.type) {
    case "title":
      return richText(prop.title).trim();
    case "rich_text":
      return richText(prop.rich_text).trim();
    case "select":
      return String((prop.select as { name?: unknown } | null)?.name ?? "").trim();
    case "email":
      return typeof prop.email === "string" ? prop.email.trim() : "";
    case "formula": {
      const formula = prop.formula as { type?: string; string?: unknown } | undefined;
      return formula?.type === "string" && typeof formula.string === "string" ? formula.string.trim() : "";
    }
    default:
      return "";
  }
}

function notionDate(prop: RawProperty | undefined): string | null {
  const start = (prop?.date as { start?: unknown } | null | undefined)?.start;
  if (typeof start !== "string") return null;
  const day = start.slice(0, 10);
  return isScheduleDay(day) ? day : null;
}

function notionRelation(prop: RawProperty | undefined): string[] {
  const items = prop?.relation;
  return Array.isArray(items)
    ? items.flatMap((item) => (item && typeof (item as { id?: unknown }).id === "string" ? [(item as { id: string }).id] : []))
    : [];
}

function notionMultiSelect(prop: RawProperty | undefined): string[] {
  const items = prop?.multi_select;
  return Array.isArray(items)
    ? items.flatMap((item) => (item && typeof (item as { name?: unknown }).name === "string" ? [(item as { name: string }).name] : []))
    : [];
}

/** "G136" from "G136 - A1.1 (Onl Mix)", "G105 -B1.2", "M40 - A1.1". Null without a leading code. */
export function classCodeFromTitle(title: string): string | null {
  const match = /^\s*([A-Za-z]{1,3}\d{1,4})(?=$|[\s\-(/])/.exec(title);
  return match ? match[1].toUpperCase() : null;
}

/** "13:00", "9:00", "20h30", "21h" → "HH:MM". Null when it is not a time. */
export function parseStartTime(text: string): string | null {
  const match = /^\s*(\d{1,2})\s*[:hH.]\s*(\d{2})?\s*$/.exec(text) ?? /^\s*(\d{1,2})\s*$/.exec(text);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? "0");
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A Klassen Datenbank page, or a warning saying why it is skipped. */
export function readClassPage(raw: RawPage): NotionClassPage | SyncWarning {
  const id = typeof raw.id === "string" ? raw.id : "";
  const title = notionText(property(raw, "Name"));
  const code = classCodeFromTitle(title);
  if (!id || !code) return { code: "", message: `“${title || "Untitled class"}” has no class code at the start of its name.` };
  const levelName = notionText(property(raw, "Level"));
  const level = NOTION_LEVEL_SLUG[levelName];
  if (!level) return { code, message: `${title}: Level “${levelName}” is not synced.` };
  const begin = notionDate(property(raw, "Begin"));
  if (!begin) return { code, message: `${title}: Begin is empty.` };
  const onOff = notionText(property(raw, "On|Off"));
  const dauer = property(raw, "Dauer (Std)")?.number;
  return {
    id,
    title,
    code,
    level,
    begin,
    end: notionDate(property(raw, "End")),
    location: notionText(property(raw, "Location")) || null,
    online: onOff === "Online" ? true : onOff === "Offline" ? false : null,
    dauerHours: typeof dauer === "number" && dauer > 0 ? dauer : null,
    teacherIds: notionRelation(property(raw, "Lehrer")),
    changedClassIds: notionRelation(property(raw, "changed class")),
  };
}

export function readScheduleRow(raw: RawPage): NotionScheduleRow {
  const ngay = notionText(property(raw, "ngày")) || null;
  const startText = notionText(property(raw, "Start"));
  const zone = notionText(property(raw, "Zeitzone"));
  return {
    classIds: notionRelation(property(raw, "Klasse")),
    weekday: ngay ? (NGAY_WEEKDAY[ngay] ?? null) : null,
    ngay,
    start: parseStartTime(startText),
    startText,
    zone: zone === "Vietnam" || zone === "Deutschland" ? zone : null,
    teacherIds: notionRelation(property(raw, "Lehrer DB")),
  };
}

export function readPayment(raw: RawPage): NotionPayment {
  const type = notionText(property(raw, "Transaction Type"));
  return {
    classIds: notionRelation(property(raw, "Class")),
    customerIds: notionRelation(property(raw, "Customer")),
    income: type === "Income" || type === "Einnahme",
    expenditure: type === "Expenditure" || type === "Ausgabe",
    cancelled: notionMultiSelect(property(raw, "Label")).includes("storniert"),
    email: normalizeGrantEmail(notionText(property(raw, "Email Kunde"))),
    name: notionText(property(raw, "Kunden Name")),
  };
}

export function readTeacher(raw: RawPage): NotionTeacher | null {
  if (typeof raw.id !== "string") return null;
  return {
    id: raw.id,
    name: notionText(property(raw, "Name")) || "Teacher",
    email: normalizeGrantEmail(notionText(property(raw, "Email"))),
  };
}

// ---------------------------------------------------------------------------
// Schedules

function formatFromZone(zone: NotionScheduleRow["zone"]): ClassFormat | null {
  return zone === "Deutschland" ? "online_de" : zone === "Vietnam" ? "online_vn" : null;
}

function expectedZone(format: ClassFormat): NotionScheduleRow["zone"] {
  return format === "online_de" ? "Deutschland" : "Vietnam";
}

/** The page that sets the pace today: the latest one begun, else the next to begin. */
function currentPage<T extends { begin: string }>(pages: readonly T[], today: string): T | null {
  const sorted = [...pages].sort((a, b) => a.begin.localeCompare(b.begin));
  return sorted.filter((page) => page.begin <= today).at(-1) ?? sorted[0] ?? null;
}

function sameLevels(a: readonly ClassLevelStart[], b: readonly ClassLevelStart[]): boolean {
  return JSON.stringify(a.map(readClassLevel)) === JSON.stringify(b.map(readClassLevel));
}

export type PlannedSchedules = {
  /** Every synced class, changed or not. */
  schedules: Omit<ClassSchedule, "updatedAt">[];
  /** Keys whose row must be written. */
  changed: string[];
  warnings: SyncWarning[];
};

/**
 * One schedule per class code. Levels on a Notion page replace the stored
 * level; levels outside the sync window stay as stored. A level without
 * Schedule DB rows keeps the slots it already had, or falls back to the
 * class's own weekdays.
 */
export function planClassSchedules(input: {
  pages: readonly NotionClassPage[];
  rows: readonly NotionScheduleRow[];
  existing: ReadonlyMap<string, ClassSchedule>;
  today: string;
}): PlannedSchedules {
  const warnings: SyncWarning[] = [];
  const rowsByPage = new Map<string, NotionScheduleRow[]>();
  for (const row of input.rows) {
    for (const id of row.classIds) rowsByPage.set(id, [...(rowsByPage.get(id) ?? []), row]);
  }
  const byCode = new Map<string, NotionClassPage[]>();
  for (const page of input.pages) byCode.set(page.code, [...(byCode.get(page.code) ?? []), page]);

  const schedules: Omit<ClassSchedule, "updatedAt">[] = [];
  const changed: string[] = [];
  for (const [code, group] of [...byCode].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }))) {
    const key = classKey(code);
    const existing = input.existing.get(key) ?? null;
    const pages = [...group].sort((a, b) => a.begin.localeCompare(b.begin));
    const current = currentPage(pages, input.today);

    let format: ClassFormat | null = null;
    const located = [current, ...[...pages].reverse()].find((page) => page?.location && LOCATION_FORMAT[page.location]);
    if (located?.location) format = LOCATION_FORMAT[located.location];
    if (current && !current.location) {
      warnings.push({ code, message: `${current.title}: Location is empty.` });
    }
    if (!format) {
      const zoned = pages.flatMap((page) => rowsByPage.get(page.id) ?? []).find((row) => row.zone);
      format = (zoned && pages.some((page) => page.online !== false) ? formatFromZone(zoned.zone) : null) ?? existing?.format ?? null;
    }

    const levels = new Map((existing?.levels ?? []).map((entry) => [entry.level, entry]));
    const seen = new Map<string, NotionClassPage>();
    for (const page of pages) {
      const twin = seen.get(page.level);
      if (twin) {
        warnings.push({ code, message: `${twin.title} and ${page.title} are both ${page.level.toUpperCase()}. Using ${page.title}.` });
      }
      seen.set(page.level, page);

      const rows = rowsByPage.get(page.id) ?? [];
      const slots: ClassSlot[] = [];
      let zoneWarned = false;
      for (const row of rows) {
        if (row.weekday === null) {
          warnings.push({ code, message: `${page.title}: a Schedule DB row has no weekday (ngày).` });
          continue;
        }
        if (!row.start) {
          warnings.push({ code, message: `${page.title}: Start “${row.startText}” on ${row.ngay} is not a time.` });
        }
        if (format && row.zone && row.zone !== expectedZone(format) && !zoneWarned) {
          zoneWarned = true;
          warnings.push({
            code,
            message: `${page.title}: Schedule DB says ${row.zone} time, but Location is ${located?.location ?? "unset"}.`,
          });
        }
        slots.push({ weekday: row.weekday, start: row.start });
      }

      const stored = levels.get(page.level);
      const keptSlots = slots.length > 0 ? slots : (stored?.slots ?? []);
      if (slots.length === 0) {
        warnings.push({
          code,
          message:
            keptSlots.length > 0 || (existing?.weekdays.length ?? 0) > 0
              ? `${page.title}: no Schedule DB rows. Using the class days already in the app.`
              : `${page.title}: no Schedule DB rows and no class days in the app. No sessions until rows exist.`,
        });
      }
      let endsOn = page.end;
      if (!endsOn && page.begin < addScheduleDays(input.today, -STALE_BEGIN_DAYS)) {
        warnings.push({ code, message: `${page.title}: began ${page.begin} and has no End. Set End or tick Archiv.` });
      }
      if (endsOn && endsOn < page.begin) {
        warnings.push({ code, message: `${page.title}: End is before Begin. End ignored.` });
        endsOn = null;
      }
      const offline = page.online === false || format === "offline_hanoi" || format === "offline_saigon";
      const minutes = page.dauerHours
        ? Math.min(480, Math.max(15, Math.round(page.dauerHours * 60)))
        : offline
          ? DEFAULT_MINUTES.offline
          : DEFAULT_MINUTES.online;
      const entry = readClassLevel({ level: page.level, startedOn: page.begin, endsOn, slots: keptSlots, minutes });
      if (entry) levels.set(page.level, entry);
    }

    const schedule: Omit<ClassSchedule, "updatedAt"> = {
      classKey: key,
      className: existing?.className ?? code,
      format,
      weekdays: existing?.weekdays ?? [],
      levels: [...levels.values()].sort((a, b) => a.startedOn.localeCompare(b.startedOn)),
      skippedDates: existing?.skippedDates ?? [],
      sessionStart: existing?.sessionStart ?? null,
      sessionMinutes: existing?.sessionMinutes ?? null,
      source: "notion",
    };
    schedules.push(schedule);
    if (
      !existing ||
      existing.source !== "notion" ||
      existing.format !== schedule.format ||
      !sameLevels(existing.levels, schedule.levels)
    ) {
      changed.push(key);
    }
  }
  return { schedules, changed, warnings };
}

// ---------------------------------------------------------------------------
// Who paid

/**
 * Paid emails per class page, with the Kunde's name. A student counts as paid
 * with any Income entry for the page that is not "storniert", unless the page
 * also has an Expenditure (refund) for them or lists them under "changed class".
 */
export function paidStudents(
  pages: readonly NotionClassPage[],
  payments: readonly NotionPayment[],
): { byPage: Map<string, Map<string, string>>; warnings: SyncWarning[] } {
  const pageById = new Map(pages.map((page) => [page.id, page]));
  type Tally = { income: boolean; refunded: boolean; email: string | null; name: string };
  const tallies = new Map<string, Map<string, Tally>>();
  for (const payment of payments) {
    if (payment.customerIds.length !== 1) continue;
    const customer = payment.customerIds[0];
    for (const pageId of payment.classIds) {
      if (!pageById.has(pageId)) continue;
      const byCustomer = tallies.get(pageId) ?? new Map<string, Tally>();
      const tally = byCustomer.get(customer) ?? { income: false, refunded: false, email: null, name: "" };
      if (payment.income && !payment.cancelled) tally.income = true;
      if (payment.expenditure) tally.refunded = true;
      tally.email ??= payment.email;
      if (!tally.name) tally.name = payment.name;
      byCustomer.set(customer, tally);
      tallies.set(pageId, byCustomer);
    }
  }

  const byPage = new Map<string, Map<string, string>>();
  const warnings: SyncWarning[] = [];
  for (const page of pages) {
    const paid = new Map<string, string>();
    const changed = new Set(page.changedClassIds);
    for (const [customer, tally] of tallies.get(page.id) ?? []) {
      if (!tally.income || tally.refunded || changed.has(customer)) continue;
      if (!tally.email) {
        warnings.push({ code: page.code, message: `${tally.name || "A student"} paid for ${page.title} but has no valid email in Kunden Datenbank.` });
        continue;
      }
      paid.set(tally.email, tally.name);
    }
    byPage.set(page.id, paid);
  }
  return { byPage, warnings };
}

/** Teacher email → class codes, from each page's Lehrer and its Schedule DB rows. */
export function teacherClasses(
  pages: readonly NotionClassPage[],
  rows: readonly NotionScheduleRow[],
  teachers: readonly NotionTeacher[],
): { byEmail: Map<string, { name: string; codes: string[] }>; warnings: SyncWarning[] } {
  const teacherById = new Map(teachers.map((teacher) => [teacher.id, teacher]));
  const pageById = new Map(pages.map((page) => [page.id, page]));
  const links: { teacherId: string; code: string }[] = [];
  for (const page of pages) for (const teacherId of page.teacherIds) links.push({ teacherId, code: page.code });
  for (const row of rows) {
    for (const classId of row.classIds) {
      const page = pageById.get(classId);
      if (page) for (const teacherId of row.teacherIds) links.push({ teacherId, code: page.code });
    }
  }

  const byEmail = new Map<string, { name: string; codes: string[] }>();
  const warnings: SyncWarning[] = [];
  const warned = new Set<string>();
  for (const { teacherId, code } of links) {
    const teacher = teacherById.get(teacherId);
    if (!teacher?.email) {
      if (teacher && !warned.has(teacherId)) {
        warned.add(teacherId);
        warnings.push({ code: "", message: `Teacher ${teacher.name} has no Email in the Lehrer DB, so no teacher access.` });
      }
      continue;
    }
    const entry = byEmail.get(teacher.email) ?? { name: teacher.name, codes: [] };
    if (!entry.codes.includes(code)) entry.codes.push(code);
    byEmail.set(teacher.email, entry);
  }
  for (const entry of byEmail.values()) entry.codes.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return { byEmail, warnings };
}

// ---------------------------------------------------------------------------
// Access

export type SyncAccount = {
  userId: string;
  email: string;
  levelAccess: string[];
  className: string | null;
  staff: boolean;
  teacher: boolean;
  teacherClasses: string[];
};

export type SyncPending = {
  email: string;
  levelAccess: string[];
  className: string | null;
  role: "staff" | "teacher" | null;
  teacherClasses: string[];
};

/** Paid emails of one page at the last successful run. */
export type SyncRoster = { code: string; level: string; emails: string[] };

export type AccountChange = {
  user_id: string;
  level_access?: string[];
  class_name?: string | null;
  set_class?: boolean;
  teacher?: boolean;
  teacher_classes?: string[];
};

export type AccessLine = { email: string; name: string; code: string; level: string; signedUp: boolean };
export type MoveLine = { email: string; name: string; from: string | null; to: string | null };
export type UnmatchedLine = { email: string; name: string; code: string };
export type TeacherLine = { email: string; name: string; codes: string[]; signedUp: boolean };

export type AccessPlan = {
  accountChanges: AccountChange[];
  pendingUpserts: SyncPending[];
  pendingDeletes: string[];
  rosters: Record<string, SyncRoster>;
  added: AccessLine[];
  removed: AccessLine[];
  moved: MoveLine[];
  unmatched: UnmatchedLine[];
  teachers: TeacherLine[];
};

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Codes in `want` that `have` lacks, compared like class keys. */
function missingCodes(have: readonly string[], want: readonly string[]): string[] {
  const keys = new Set(have.map((name) => classKey(name)));
  return want.filter((code) => !keys.has(classKey(code)));
}

/**
 * The access changes for one sync. Learners get every half-level they paid
 * for and move to the class whose paid level began most recently. A student
 * on a page's previous roster who is no longer paid there loses that level
 * (unless paid for it on another page), and the class when it was that one.
 * Teachers only gain classes. Admins, staff, and teachers never get learner
 * changes. Without a previous roster nothing is removed.
 */
export function planAccess(input: {
  pages: readonly NotionClassPage[];
  paid: ReadonlyMap<string, ReadonlyMap<string, string>>;
  previous: Readonly<Record<string, SyncRoster>>;
  teachers: ReadonlyMap<string, { name: string; codes: string[] }>;
  accounts: readonly SyncAccount[];
  pending: readonly SyncPending[];
  today: string;
}): AccessPlan {
  const accountByEmail = new Map(input.accounts.map((account) => [account.email, account]));
  const pendingByEmail = new Map(input.pending.map((row) => [row.email, row]));
  const plan: AccessPlan = {
    accountChanges: [],
    pendingUpserts: [],
    pendingDeletes: [],
    rosters: {},
    added: [],
    removed: [],
    moved: [],
    unmatched: [],
    teachers: [],
  };

  for (const page of input.pages) {
    plan.rosters[page.id] = { code: page.code, level: page.level, emails: [...(input.paid.get(page.id)?.keys() ?? [])].sort() };
  }

  for (const [email, { name, codes }] of input.teachers) {
    if (isAdminUser({ email })) continue;
    const account = accountByEmail.get(email);
    if (account) {
      if (account.staff) continue;
      const have = account.teacher ? account.teacherClasses : [];
      const missing = missingCodes(have, codes);
      if (account.teacher && missing.length === 0) continue;
      plan.accountChanges.push({ user_id: account.userId, teacher: true, teacher_classes: [...have, ...missing] });
      plan.teachers.push({ email, name, codes: missing, signedUp: true });
      continue;
    }
    const row = pendingByEmail.get(email);
    if (row?.role === "staff") continue;
    const have = row?.role === "teacher" ? row.teacherClasses : [];
    const missing = missingCodes(have, codes);
    if (row?.role === "teacher" && missing.length === 0) continue;
    plan.pendingUpserts.push({
      email,
      levelAccess: row?.levelAccess ?? [],
      className: row?.className ?? null,
      role: "teacher",
      teacherClasses: [...have, ...missing],
    });
    plan.teachers.push({ email, name, codes: missing, signedUp: false });
  }

  const emails = new Set<string>();
  for (const page of input.pages) {
    for (const email of input.paid.get(page.id)?.keys() ?? []) emails.add(email);
    for (const email of input.previous[page.id]?.emails ?? []) emails.add(email);
  }

  for (const email of [...emails].sort()) {
    if (input.teachers.has(email) || isAdminUser({ email })) continue;
    const paidPages = input.pages.filter((page) => input.paid.get(page.id)?.has(email));
    const droppedPages = input.pages.filter(
      (page) => input.previous[page.id]?.emails.includes(email) && !input.paid.get(page.id)?.has(email),
    );
    const name =
      paidPages.map((page) => input.paid.get(page.id)?.get(email)).find((value) => value) ?? "";
    const grant = [...new Set(paidPages.map((page) => page.level))];
    const remove = new Set(droppedPages.map((page) => page.level).filter((level) => !grant.includes(level)));
    const target = currentPage(paidPages, input.today)?.code ?? null;
    const paidCodes = new Set(paidPages.map((page) => classKey(page.code)));
    const droppedCodes = new Set(droppedPages.map((page) => classKey(page.code)).filter((key) => !paidCodes.has(key)));
    const levelCode = (level: string, from: readonly NotionClassPage[]) =>
      from.find((page) => page.level === level)?.code ?? target ?? "";

    const account = accountByEmail.get(email);
    if (account) {
      if (account.staff || account.teacher) continue;
      const kept = account.levelAccess.filter((slug) => !remove.has(slug));
      const fresh = grant.filter((slug) => !kept.includes(slug));
      const levelAccess = [...kept, ...fresh];
      const change: AccountChange = { user_id: account.userId };
      if (!sameKeys(levelAccess, account.levelAccess)) change.level_access = levelAccess;
      for (const level of fresh) plan.added.push({ email, name, code: levelCode(level, paidPages), level, signedUp: true });
      for (const level of account.levelAccess.filter((slug) => remove.has(slug))) {
        plan.removed.push({ email, name, code: levelCode(level, droppedPages), level, signedUp: true });
      }
      const currentKey = classKey(account.className);
      if (target && currentKey !== classKey(target)) {
        change.class_name = target;
        change.set_class = true;
        plan.moved.push({ email, name, from: account.className, to: target });
      } else if (!target && account.className && droppedCodes.has(currentKey)) {
        change.class_name = null;
        change.set_class = true;
        plan.moved.push({ email, name, from: account.className, to: null });
      }
      if (Object.keys(change).length > 1) plan.accountChanges.push(change);
      continue;
    }

    const row = pendingByEmail.get(email);
    if (row?.role) continue;
    if (target) plan.unmatched.push({ email, name, code: target });
    const before = row?.levelAccess ?? [];
    const kept = before.filter((slug) => !remove.has(slug));
    const fresh = grant.filter((slug) => !kept.includes(slug));
    const levelAccess = [...kept, ...fresh];
    const className =
      target ?? (row?.className && droppedCodes.has(classKey(row.className)) ? null : (row?.className ?? null));
    for (const level of fresh) plan.added.push({ email, name, code: levelCode(level, paidPages), level, signedUp: false });
    for (const level of before.filter((slug) => remove.has(slug))) {
      plan.removed.push({ email, name, code: levelCode(level, droppedPages), level, signedUp: false });
    }
    if (levelAccess.length === 0 && !className) {
      if (row) plan.pendingDeletes.push(email);
      continue;
    }
    if (!row || !sameKeys(levelAccess, before) || classKey(className) !== classKey(row.className)) {
      plan.pendingUpserts.push({ email, levelAccess, className, role: null, teacherClasses: [] });
    }
  }
  return plan;
}
