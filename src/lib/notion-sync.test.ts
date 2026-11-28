import assert from "node:assert/strict";
import test from "node:test";
import type { ClassSchedule } from "./class-schedule.js";
import {
  classCodeFromTitle,
  paidStudents,
  parseStartTime,
  planAccess,
  planClassSchedules,
  readClassPage,
  readPayment,
  readScheduleRow,
  type NotionClassPage,
  type NotionPayment,
  type NotionScheduleRow,
  type SyncAccount,
} from "./notion-sync.js";

function page(overrides: Partial<NotionClassPage> = {}): NotionClassPage {
  return {
    id: "p-a11",
    title: "G136 - A1.1 (Onl Mix)",
    code: "G136",
    level: "a1-1",
    begin: "2026-09-07",
    end: "2026-11-20",
    location: "Online VN",
    online: true,
    dauerHours: null,
    teacherIds: [],
    changedClassIds: [],
    ...overrides,
  };
}

function row(overrides: Partial<NotionScheduleRow> = {}): NotionScheduleRow {
  return {
    classIds: ["p-a11"],
    weekday: 1,
    ngay: "T2",
    start: "19:30",
    startText: "19:30",
    zone: "Vietnam",
    teacherIds: [],
    ...overrides,
  };
}

function payment(overrides: Partial<NotionPayment> = {}): NotionPayment {
  return {
    classIds: ["p-a11"],
    customerIds: ["c-lan"],
    income: true,
    expenditure: false,
    cancelled: false,
    email: "lan@example.com",
    name: "Lan",
    ...overrides,
  };
}

function account(overrides: Partial<SyncAccount> = {}): SyncAccount {
  return {
    userId: "u-lan",
    email: "lan@example.com",
    levelAccess: [],
    className: null,
    staff: false,
    teacher: false,
    teacherClasses: [],
    ...overrides,
  };
}

const TODAY = "2026-11-28";

test("class codes come from the start of the Notion title", () => {
  assert.equal(classCodeFromTitle("G136 - A1.1 (Onl Mix) 13:00 VN"), "G136");
  assert.equal(classCodeFromTitle("G105 -B1.2"), "G105");
  assert.equal(classCodeFromTitle("m40 (Hanoi)"), "M40");
  assert.equal(classCodeFromTitle("Lớp mới"), null);
  assert.equal(classCodeFromTitle("G136abc"), null);
});

test("start times accept the ways Schedule DB writes them", () => {
  assert.equal(parseStartTime("13:00"), "13:00");
  assert.equal(parseStartTime("9:00"), "09:00");
  assert.equal(parseStartTime("20h30"), "20:30");
  assert.equal(parseStartTime("21h"), "21:00");
  assert.equal(parseStartTime("19"), "19:00");
  assert.equal(parseStartTime("abends"), null);
  assert.equal(parseStartTime("25:00"), null);
});

test("Notion page JSON becomes a class page, a schedule row, and a payment", () => {
  const read = readClassPage({
    id: "p1",
    properties: {
      Name: { type: "title", title: [{ plain_text: "G136 - A1.1" }] },
      Level: { type: "select", select: { name: "A1.1" } },
      Begin: { type: "date", date: { start: "2026-09-07" } },
      End: { type: "date", date: { start: "2026-11-20T00:00:00.000+07:00" } },
      Location: { type: "select", select: { name: "Online VN" } },
      "On|Off": { type: "select", select: { name: "Online" } },
      "Dauer (Std)": { type: "number", number: 1.5 },
      Lehrer: { type: "relation", relation: [{ id: "t1" }] },
    },
  });
  assert.ok("id" in read);
  assert.equal(read.code, "G136");
  assert.equal(read.level, "a1-1");
  assert.equal(read.end, "2026-11-20");
  assert.equal(read.dauerHours, 1.5);
  assert.deepEqual(read.teacherIds, ["t1"]);

  const skipped = readClassPage({
    id: "p2",
    properties: {
      Name: { type: "title", title: [{ plain_text: "G140 - Prüfung B1" }] },
      Level: { type: "select", select: { name: "Prüfungsvorbereitung" } },
    },
  });
  assert.ok(!("id" in skipped));

  const scheduleRow = readScheduleRow({
    properties: {
      Klasse: { type: "relation", relation: [{ id: "p1" }] },
      "ngày": { type: "select", select: { name: "T5" } },
      Start: { type: "rich_text", rich_text: [{ plain_text: "20h30" }] },
      Zeitzone: { type: "select", select: { name: "Vietnam" } },
    },
  });
  assert.equal(scheduleRow.weekday, 4);
  assert.equal(scheduleRow.start, "20:30");

  const paid = readPayment({
    properties: {
      Class: { type: "relation", relation: [{ id: "p1" }] },
      Customer: { type: "relation", relation: [{ id: "c1" }] },
      "Transaction Type": { type: "select", select: { name: "Income" } },
      Label: { type: "multi_select", multi_select: [{ name: "Kaution" }] },
      "Email Kunde": { type: "formula", formula: { type: "string", string: " Lan@Example.com " } },
      "Kunden Name": { type: "formula", formula: { type: "string", string: "Lan" } },
    },
  });
  assert.equal(paid.income, true);
  assert.equal(paid.cancelled, false);
  assert.equal(paid.email, "lan@example.com");
});

test("every half-level of a code becomes one class with its own days and times", () => {
  const a12 = page({ id: "p-a12", title: "G136 - A1.2", level: "a1-2", begin: "2026-11-23", end: null });
  const planned = planClassSchedules({
    pages: [page(), a12],
    rows: [
      row(),
      row({ weekday: 4, ngay: "T5", start: "20:00" }),
      row({ classIds: ["p-a12"], weekday: 2, ngay: "T3", start: "18:00" }),
    ],
    existing: new Map(),
    today: TODAY,
  });
  assert.equal(planned.schedules.length, 1);
  const schedule = planned.schedules[0];
  assert.equal(schedule.classKey, "g136");
  assert.equal(schedule.className, "G136");
  assert.equal(schedule.format, "online_vn");
  assert.equal(schedule.source, "notion");
  assert.deepEqual(schedule.levels, [
    {
      level: "a1-1",
      startedOn: "2026-09-07",
      endsOn: "2026-11-20",
      slots: [
        { weekday: 1, start: "19:30" },
        { weekday: 4, start: "20:00" },
      ],
      minutes: 90,
    },
    { level: "a1-2", startedOn: "2026-11-23", slots: [{ weekday: 2, start: "18:00" }], minutes: 90 },
  ]);
  assert.deepEqual(planned.changed, ["g136"]);
});

test("an unchanged class is not written again", () => {
  const input = { pages: [page()], rows: [row()], today: TODAY };
  const first = planClassSchedules({ ...input, existing: new Map() });
  const stored = new Map(
    first.schedules.map((schedule): [string, ClassSchedule] => [schedule.classKey, { ...schedule, updatedAt: null }]),
  );
  const second = planClassSchedules({ ...input, existing: stored });
  assert.deepEqual(second.changed, []);
});

test("offline classes default to 150 minutes, and Dauer wins when set", () => {
  const offline = planClassSchedules({
    pages: [page({ location: "Hanoi", online: false })],
    rows: [row()],
    existing: new Map(),
    today: TODAY,
  });
  assert.equal(offline.schedules[0].format, "offline_hanoi");
  assert.equal(offline.schedules[0].levels[0].minutes, 150);

  const timed = planClassSchedules({
    pages: [page({ dauerHours: 2 })],
    rows: [row()],
    existing: new Map(),
    today: TODAY,
  });
  assert.equal(timed.schedules[0].levels[0].minutes, 120);
});

test("a level without Schedule DB rows keeps the app's class days and warns", () => {
  const existing: ClassSchedule = {
    classKey: "g136",
    className: "G136 Abend",
    format: "online_vn",
    weekdays: [2, 5],
    levels: [{ level: "a1-1", startedOn: "2026-09-01" }],
    skippedDates: ["2026-10-20"],
    sessionStart: "19:00",
    sessionMinutes: null,
    updatedAt: null,
  };
  const planned = planClassSchedules({
    pages: [page()],
    rows: [],
    existing: new Map([["g136", existing]]),
    today: TODAY,
  });
  const schedule = planned.schedules[0];
  assert.equal(schedule.className, "G136 Abend");
  assert.deepEqual(schedule.weekdays, [2, 5]);
  assert.equal(schedule.sessionStart, "19:00");
  assert.deepEqual(schedule.skippedDates, ["2026-10-20"]);
  assert.equal(schedule.levels[0].startedOn, "2026-09-07");
  assert.equal(schedule.levels[0].slots, undefined);
  assert.ok(planned.warnings.some((warning) => warning.message.includes("no Schedule DB rows")));
});

test("an old page without End is a warning", () => {
  const planned = planClassSchedules({
    pages: [page({ begin: "2024-10-07", end: null })],
    rows: [row()],
    existing: new Map(),
    today: TODAY,
  });
  assert.ok(planned.warnings.some((warning) => warning.message.includes("has no End")));
});

test("a Zeitzone that does not match Location is a warning", () => {
  const planned = planClassSchedules({
    pages: [page()],
    rows: [row({ zone: "Deutschland" })],
    existing: new Map(),
    today: TODAY,
  });
  assert.equal(planned.schedules[0].format, "online_vn");
  assert.ok(planned.warnings.some((warning) => warning.message.includes("Deutschland")));
});

test("paid means an Income entry that is not cancelled, refunded, or moved", () => {
  const pages = [page({ changedClassIds: ["c-hoa"] })];
  const { byPage, warnings } = paidStudents(pages, [
    payment(),
    payment({ customerIds: ["c-minh"], email: "minh@example.com", name: "Minh", cancelled: true }),
    payment({ customerIds: ["c-tuan"], email: "tuan@example.com", name: "Tuan" }),
    payment({ customerIds: ["c-tuan"], email: "tuan@example.com", name: "Tuan", income: false, expenditure: true }),
    payment({ customerIds: ["c-hoa"], email: "hoa@example.com", name: "Hoa" }),
    payment({ customerIds: ["c-an"], email: null, name: "An" }),
    payment({ classIds: ["p-other"], customerIds: ["c-binh"], email: "binh@example.com" }),
  ]);
  assert.deepEqual([...(byPage.get("p-a11") ?? new Map())], [["lan@example.com", "Lan"]]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /An paid/);
});

function paid(entries: Record<string, string[]>): Map<string, Map<string, string>> {
  return new Map(
    Object.entries(entries).map(([pageId, emails]) => [pageId, new Map(emails.map((email) => [email, email.split("@")[0]]))]),
  );
}

test("a paid learner gets the level and the class whose level began last", () => {
  const a12 = page({ id: "p-a12", title: "G140 - A1.2", code: "G140", level: "a1-2", begin: "2026-11-23" });
  const plan = planAccess({
    pages: [page(), a12],
    paid: paid({ "p-a11": ["lan@example.com"], "p-a12": ["lan@example.com"] }),
    previous: {},
    teachers: new Map(),
    accounts: [account({ levelAccess: ["a1-1"], className: "G136" })],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, [
    { user_id: "u-lan", level_access: ["a1-1", "a1-2"], class_name: "G140", set_class: true },
  ]);
  assert.deepEqual(plan.added.map((line) => line.level), ["a1-2"]);
  assert.deepEqual(plan.moved, [{ email: "lan@example.com", name: "lan", from: "G136", to: "G140" }]);
  assert.deepEqual(plan.rosters["p-a11"], { code: "G136", level: "a1-1", emails: ["lan@example.com"] });
});

test("nothing changes for a learner who already has the level and the class", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": ["lan@example.com"] }),
    previous: {},
    teachers: new Map(),
    accounts: [account({ levelAccess: ["a1-1"], className: "g136" })],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, []);
  assert.deepEqual(plan.moved, []);
});

test("the first run never removes access", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": [] }),
    previous: {},
    teachers: new Map(),
    accounts: [account({ levelAccess: ["a1-1"], className: "G136" })],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, []);
  assert.deepEqual(plan.removed, []);
});

test("a learner dropped from a roster loses that level and that class", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": [] }),
    previous: { "p-a11": { code: "G136", level: "a1-1", emails: ["lan@example.com"] } },
    teachers: new Map(),
    accounts: [account({ levelAccess: ["a1-1", "a2-1"], className: "G136" })],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, [
    { user_id: "u-lan", level_access: ["a2-1"], class_name: null, set_class: true },
  ]);
  assert.deepEqual(plan.removed.map((line) => [line.code, line.level]), [["G136", "a1-1"]]);
});

test("a level paid on another page is kept when one roster drops the learner", () => {
  const other = page({ id: "p-b", title: "G150 - A1.1", code: "G150", begin: "2026-10-01" });
  const plan = planAccess({
    pages: [page(), other],
    paid: paid({ "p-a11": [], "p-b": ["lan@example.com"] }),
    previous: { "p-a11": { code: "G136", level: "a1-1", emails: ["lan@example.com"] } },
    teachers: new Map(),
    accounts: [account({ levelAccess: ["a1-1"], className: "G136" })],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, [{ user_id: "u-lan", class_name: "G150", set_class: true }]);
  assert.deepEqual(plan.removed, []);
});

test("staff and teacher accounts never get learner changes", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": ["lan@example.com", "mai@example.com"] }),
    previous: {},
    teachers: new Map(),
    accounts: [
      account({ staff: true }),
      account({ userId: "u-mai", email: "mai@example.com", teacher: true, teacherClasses: ["G136"] }),
    ],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, []);
});

test("teachers only gain classes, on accounts and pending invites", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({}),
    previous: {},
    teachers: new Map([
      ["thu@example.com", { name: "Thu", codes: ["G136", "G140"] }],
      ["new@example.com", { name: "New", codes: ["G136"] }],
    ]),
    accounts: [
      account({ userId: "u-thu", email: "thu@example.com", teacher: true, teacherClasses: ["G100", "g136"] }),
    ],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.accountChanges, [
    { user_id: "u-thu", teacher: true, teacher_classes: ["G100", "g136", "G140"] },
  ]);
  assert.deepEqual(plan.pendingUpserts, [
    { email: "new@example.com", levelAccess: [], className: null, role: "teacher", teacherClasses: ["G136"] },
  ]);
});

test("paid people without an account get a pending invite and are listed", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": ["lan@example.com"] }),
    previous: {},
    teachers: new Map(),
    accounts: [],
    pending: [],
    today: TODAY,
  });
  assert.deepEqual(plan.pendingUpserts, [
    { email: "lan@example.com", levelAccess: ["a1-1"], className: "G136", role: null, teacherClasses: [] },
  ]);
  assert.deepEqual(plan.unmatched, [{ email: "lan@example.com", name: "lan", code: "G136" }]);
});

test("a pending invite with nothing left is deleted", () => {
  const plan = planAccess({
    pages: [page()],
    paid: paid({ "p-a11": [] }),
    previous: { "p-a11": { code: "G136", level: "a1-1", emails: ["lan@example.com"] } },
    teachers: new Map(),
    accounts: [],
    pending: [{ email: "lan@example.com", levelAccess: ["a1-1"], className: "G136", role: null, teacherClasses: [] }],
    today: TODAY,
  });
  assert.deepEqual(plan.pendingDeletes, ["lan@example.com"]);
  assert.deepEqual(plan.pendingUpserts, []);
});
