import assert from "node:assert/strict";
import test from "node:test";
import {
  LEARNING_PRACTICE_FAILED,
  LEARNING_STUDY_FINISHED,
  buildContinuationReport,
  buildLearningBoard,
  readContinuationSource,
  type ContinuationLearner,
  type ContinuationLevel,
  type LearningCourseMap,
  type LearningKind,
  type LearningLearner,
  type LearningWindow,
} from "./admin-learning";
import type { ClassSchedule } from "./class-schedule";

const NOW = Date.parse("2026-10-10T12:00:00+07:00");

const COURSE: LearningCourseMap = {
  lessons: new Map([
    [
      "a1/l1",
      { key: "a1/l1", label: "Lektion 1", courseId: "a1", courseLabel: "A1", order: 0, paced: true },
    ],
  ]),
  partsByCourse: new Map([["a1", 40]]),
};

function learner(
  userId: string,
  signup: string | null,
  options: {
    className?: string;
    courseIds?: string[];
    left?: { partNumber: number; at: string; kind?: LearningKind }[];
  } = {},
): LearningLearner {
  return {
    userId,
    displayName: userId,
    email: null,
    className: options.className ?? null,
    classKey: (options.className ?? "").toLowerCase(),
    signupMs: signup ? Date.parse(signup) : null,
    courseIds: options.courseIds ?? ["a1"],
    leftParts: (options.left ?? []).map((entry) => ({
      lessonKey: "a1/l1",
      kind: entry.kind ?? "study",
      partNumber: entry.partNumber,
      at: Date.parse(entry.at),
    })),
  };
}

/** [userId, iso, partNumber, code] */
function windowOf(events: [string, string, number, number?][]): LearningWindow {
  const users: string[] = [];
  const flat: number[] = [];
  for (const [userId, at, partNumber, code] of events) {
    if (!users.includes(userId)) users.push(userId);
    flat.push(
      users.indexOf(userId),
      Math.floor(Date.parse(at) / 60_000),
      0,
      partNumber,
      code ?? LEARNING_STUDY_FINISHED,
    );
  }
  return { ready: true, users, lessons: ["a1/l1"], events: flat, loadedAt: "" };
}

function board(learners: LearningLearner[], window: LearningWindow, windowDays = 30) {
  return buildLearningBoard({
    learners,
    allLearners: learners,
    window,
    course: COURSE,
    windowDays,
    now: NOW,
  });
}

test("activation counts a first part within 48 hours and leaves pending signups out", () => {
  const { activation } = board(
    [
      learner("fast", "2026-10-08T10:00:00+07:00"),
      learner("missed", "2026-10-01T10:00:00+07:00"),
      learner("pending", "2026-10-10T08:00:00+07:00"),
      learner("locked", "2026-10-02T10:00:00+07:00", { courseIds: [] }),
    ],
    windowOf([["fast", "2026-10-08T10:30:00+07:00", 1]]),
  );
  assert.equal(activation.signups, 4);
  assert.equal(activation.activated, 1);
  assert.equal(activation.pending, 1);
  assert.equal(activation.missedWithAccess, 1);
  assert.equal(activation.missedNoAccess, 1);
  assert.equal(activation.rate, 1 / 3);
  assert.equal(activation.medianMinutes, 30);
  assert.equal(activation.buckets.find((bucket) => bucket.key === "1h")?.count, 1);
  assert.equal(activation.noPart, 3);
});

test("pace follows the class schedule, and catch-up needs a week to tell", () => {
  const events: [string, string, number][] = [];
  // Six new parts a day from 4 to 9 October: behind at first, in sync by the 8th.
  let part = 1;
  for (let day = 4; day <= 9; day += 1) {
    for (let index = 0; index < 6; index += 1) {
      events.push(["steady", `2026-10-0${day}T09:0${index}:00+07:00`, part]);
      part += 1;
    }
  }
  events.push(["late", "2026-10-06T09:00:00+07:00", 1], ["late", "2026-10-06T09:10:00+07:00", 2]);
  const { pace } = board(
    [
      learner("steady", "2026-10-01T08:00:00+07:00", { className: "K" }),
      learner("late", "2026-10-05T08:00:00+07:00", { className: "K" }),
    ],
    windowOf(events),
  );
  const steady = pace.students.find((student) => student.userId === "steady");
  const late = pace.students.find((student) => student.userId === "late");
  assert.ok(steady && late);
  assert.equal(steady.courseDay, 10);
  assert.equal(steady.expected, 36);
  assert.equal(steady.done, 36);
  assert.equal(steady.behind, 0);
  assert.equal(steady.onPace, true);
  // The late joiner is held to the class's day 1, not their own signup.
  assert.equal(late.expected, 36);
  assert.equal(late.behind, 34);
  assert.equal(late.daysBehind, 8.5);
  assert.equal(pace.active, 2);
  assert.equal(pace.onPace, 1);
  assert.equal(pace.rate, 0.5);
  assert.equal(pace.catchUp.episodes, 2);
  assert.equal(pace.catchUp.caught, 1);
  assert.equal(pace.catchUp.tooRecent, 1);
  assert.equal(pace.catchUp.rate, 1);
  assert.equal(pace.catchUp.medianDays, 7);
  assert.deepEqual(
    pace.slipByDay.bars.filter((bar) => bar.count > 0).map((bar) => bar.key),
    ["1", "5"],
  );
});

test("continuation and drop-off use part starts, including parts left unfinished", () => {
  const { continuation, dropOff } = board(
    [
      learner("r", "2026-10-01T08:00:00+07:00", {
        left: [{ partNumber: 2, at: "2026-10-09T11:00:00+07:00" }],
      }),
      learner("s", "2026-10-01T08:00:00+07:00", {
        left: [{ partNumber: 2, at: "2026-10-09T12:00:00+07:00" }],
      }),
      learner("t", "2026-10-01T08:00:00+07:00", {
        left: [{ partNumber: 2, at: "2026-10-09T12:30:00+07:00" }],
      }),
    ],
    windowOf([
      ["r", "2026-10-09T09:00:00+07:00", 1],
      ["t", "2026-10-09T13:00:00+07:00", 2, LEARNING_PRACTICE_FAILED],
    ]),
  );
  assert.equal(continuation.continued, 1);
  assert.equal(continuation.eligible, 1);
  assert.equal(continuation.buckets.find((bucket) => bucket.key === "24h")?.count, 1);
  // Three left study part 2. The failed practice part has one starter and stays out.
  assert.deepEqual(
    dropOff.map((row) => [row.key, row.started, row.finished, row.rate]),
    [["a1/l1|study|2", 3, 0, 1]],
  );
});

test("retention counts a part on the exact day after signup, once that day is over", () => {
  const { retention } = board(
    [learner("u", "2026-10-01T08:00:00+07:00")],
    windowOf([
      ["u", "2026-10-01T09:00:00+07:00", 1],
      ["u", "2026-10-02T09:00:00+07:00", 2],
      ["u", "2026-10-08T09:00:00+07:00", 3],
    ]),
  );
  assert.equal(retention.d1.rate, 1);
  assert.equal(retention.d7.rate, 1);
  assert.equal(retention.d30.eligible, 0);
  assert.equal(retention.d30.rate, null);
});

const LEVELS: ContinuationLevel[] = ["a1-1", "a1-2", "a2-1"].map((slug) => ({
  slug,
  label: slug.toUpperCase(),
  lessons: [1, 2].map((number) => ({ key: `${slug}/lektion-${number}`, label: `Lektion ${number}` })),
  parts: 10,
}));

function classOf(name: string, levels: ClassSchedule["levels"], weekdays: number[] = []): ClassSchedule {
  return {
    classKey: name.toLowerCase(),
    className: name,
    format: null,
    weekdays,
    levels,
    skippedDates: [],
    updatedAt: null,
  };
}

function student(name: string, options: Partial<ContinuationLearner> = {}): ContinuationLearner {
  return {
    name,
    className: null,
    levels: ["a1-1"],
    lastLesson: null,
    lastAt: null,
    doneParts: 0,
    practiceDays: [],
    ...options,
  };
}

function continuationOf(
  learners: ContinuationLearner[],
  schedules: ClassSchedule[] = [],
  reached: Record<string, number> = {},
) {
  return buildContinuationReport({ source: { learners, reached }, schedules, levels: LEVELS, now: NOW });
}

test("a level enters the continuation rate 14 days after it ends", () => {
  const { report } = continuationOf(
    [
      student("bought", { className: "Old", levels: ["a1-1", "a1-2"], practiceDays: [20260901] }),
      student("left", { className: "old " }),
      student("on the day", { className: "Edge" }),
      student("deciding", { className: "Fresh" }),
      student("running", { className: "Now" }),
      student("no class"),
    ],
    [
      classOf("Old", [{ level: "a1-1", startedOn: "2026-08-01", endsOn: "2026-09-20" }]),
      classOf("Edge", [{ level: "a1-1", startedOn: "2026-08-01", endsOn: "2026-09-26" }]),
      classOf("Fresh", [{ level: "a1-1", startedOn: "2026-08-01", endsOn: "2026-09-27" }]),
      classOf("Now", [{ level: "a1-1", startedOn: "2026-09-01", endsOn: "2026-10-10" }]),
    ],
  );
  assert.deepEqual(report.renewal.overall, { continued: 1, total: 3, rate: 1 / 3 });
  assert.deepEqual(report.renewal.deciding, { continued: 0, total: 1 });
  // "bought" also holds A1.2, which has no dates; "no class" has none at all.
  assert.deepEqual(report.renewal.leftOut, { continued: 0, total: 2 });
  assert.deepEqual(
    report.renewal.months.map((month) => [month.key, month.total]),
    [["2026-09", 3]],
  );
});

test("the last level is never counted, and a missing end date comes from the class days", () => {
  const { report } = continuationOf(
    [
      student("top", { className: "Top", levels: ["a2-1"] }),
      // Two Lektionen on Mondays: 7 and 14 September.
      student("counted", { className: "Mondays", practiceDays: [20260907] }),
    ],
    [
      classOf("Top", [{ level: "a2-1", startedOn: "2026-08-01", endsOn: "2026-09-10" }]),
      classOf("Mondays", [{ level: "a1-1", startedOn: "2026-09-07" }], [1]),
    ],
  );
  assert.equal(report.renewal.overall.total, 1);
  assert.equal(report.renewal.months[0].key, "2026-09");
  assert.equal(report.renewal.leftOut.total, 0);
});

test("a student who moved class uses the start of the next level as the end", () => {
  const { report } = continuationOf(
    [student("moved", { className: "New", levels: ["a1-1", "a1-2"], practiceDays: [20260901] })],
    [classOf("New", [{ level: "a1-2", startedOn: "2026-09-15", endsOn: "2026-12-01" }])],
  );
  assert.deepEqual(report.renewal.overall, { continued: 1, total: 1, rate: 1 });
  assert.equal(report.renewal.ungrouped, 1);
});

test("practice groups average over the level, from the day the app was first used", () => {
  const { report } = continuationOf(
    [
      // The app starts on 1 September: two weeks count, not fifteen.
      student("high", {
        className: "K",
        levels: ["a1-1", "a1-2"],
        practiceDays: [20260901, 20260902, 20260903, 20260904, 20260905, 20260906],
      }),
      student("steady", { className: "K", practiceDays: [20260901, 20260908] }),
      student("low", { className: "K", practiceDays: [20260914, 20260920] }),
      student("none", { className: "K", practiceDays: [20260920] }),
    ],
    [classOf("K", [{ level: "a1-1", startedOn: "2026-06-01", endsOn: "2026-09-14" }])],
  );
  assert.deepEqual(
    report.renewal.groups.map((group) => [group.key, group.continued, group.total]),
    [
      ["high", 1, 1],
      ["steady", 0, 1],
      ["low", 0, 1],
      ["none", 0, 1],
    ],
  );
  assert.equal(report.renewal.regular.rate, 0.5);
  assert.equal(report.renewal.irregular.rate, 0);
});

test("students who stopped are counted at their last Lektion", () => {
  const { report, stopped } = continuationOf(
    [
      student("gone", {
        className: "K",
        lastLesson: "a1-1/lektion-1",
        lastAt: "2026-09-26T09:00:00+07:00",
        doneParts: 3,
      }),
      student("active", { lastLesson: "a1-1/lektion-1", lastAt: "2026-09-27T09:00:00+07:00" }),
      student("done", { lastLesson: "a1-1/lektion-2", lastAt: "2026-09-01T09:00:00+07:00", doneParts: 10 }),
      student("never"),
      student("early", { practiceDays: [20260912] }),
    ],
    [],
    { "a1-1/lektion-1": 4, "a1-1/lektion-2": 1 },
  );
  const { levels, ...totals } = report.dropOff;
  assert.deepEqual(totals, { stopped: 1, active: 1, finishedLevel: 1, neverStarted: 1, unknownLesson: 1 });
  assert.deepEqual(
    levels[0].lessons.map((lesson) => [lesson.key, lesson.stopped, lesson.reached, lesson.last]),
    [
      ["a1-1/lektion-1", 1, 4, false],
      ["a1-1/lektion-2", 0, 1, true],
    ],
  );
  assert.deepEqual(stopped, [
    { lessonKey: "a1-1/lektion-1", name: "gone", className: "K", lastDay: "2026-09-26" },
  ]);
});

test("the database document is read, and anything else is refused", () => {
  const source = readContinuationSource({
    learners: [["An", null, ["a1-1"], "a1-1/lektion-1", "2026-09-26T02:00:00+00:00", 3, [20260926]]],
    reached: { "a1-1/lektion-1": 1 },
  });
  assert.equal(source?.learners[0].name, "An");
  assert.equal(source?.learners[0].doneParts, 3);
  assert.equal(readContinuationSource(null), null);
  assert.equal(readContinuationSource({ learners: {} }), null);
});
