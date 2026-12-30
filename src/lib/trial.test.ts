import assert from "node:assert/strict";
import test from "node:test";
import {
  extendedTrialEnd,
  trialDaysLeft,
  trialEndAfter,
  trialEndLabel,
  trialOpens,
  trialReminderCopy,
  trialScreenFor,
  trialSeenKey,
  trialState,
  type TrialScreen,
} from "./trial.js";

const start = new Date("2026-12-28T04:30:00.000Z"); // 11:30 in Vietnam
const end = trialEndAfter(start).toISOString();
const at = (iso: string) => new Date(iso);

test("a trial runs to the end of the 14th day in Vietnam", () => {
  assert.equal(end, "2027-01-11T16:59:59.000Z");
  assert.equal(trialEndLabel(end), "11/01/2027");
  assert.equal(trialDaysLeft(end, start), 14);
});

test("a start just after midnight in Vietnam counts from the new day", () => {
  assert.equal(trialEndAfter(at("2026-12-27T17:05:00.000Z")).toISOString(), end);
});

test("waits for the first open, then runs, then ends by itself", () => {
  const record = { grantedAt: start.toISOString(), endsAt: null, levels: [] };
  assert.equal(trialState(record, start), "waiting");
  assert.equal(trialState({ ...record, endsAt: end }, at("2027-01-11T16:59:58.000Z")), "active");
  assert.equal(trialState({ ...record, endsAt: end }, at("2027-01-11T16:59:59.000Z")), "ended");
  assert.equal(trialState({ grantedAt: null, endsAt: null, levels: [] }, start), "none");
});

test("a paid level replaces the trial, even after it ended", () => {
  const record = { grantedAt: start.toISOString(), endsAt: end, levels: ["a1-1"] };
  assert.equal(trialState(record, start), "none");
  assert.equal(trialState(record, at("2027-02-01T00:00:00.000Z")), "none");
});

test("opens Lektion 1 to 3 of A1.1 only, and only while it runs", () => {
  const active = { status: "active" } as const;
  assert.equal(trialOpens(active, "a1-1"), true);
  assert.equal(trialOpens(active, "a1-1", "lektion-1"), true);
  assert.equal(trialOpens(active, "a1-1", "lektion-3"), true);
  assert.equal(trialOpens(active, "a1-1", "lektion-4"), false);
  assert.equal(trialOpens(active, "a1-1", "lektion-10"), false);
  assert.equal(trialOpens(active, "a1-2", "lektion-1"), false);
  assert.equal(trialOpens({ status: "ended" }, "a1-1", "lektion-1"), false);
  assert.equal(trialOpens(null, "a1-1"), false);
});

test("an extension adds 7 days to a running trial and restarts an ended one from today", () => {
  assert.equal(extendedTrialEnd(end, start).toISOString(), "2027-01-18T16:59:59.000Z");
  assert.equal(
    extendedTrialEnd(end, at("2027-02-01T05:00:00.000Z")).toISOString(),
    "2027-02-08T16:59:59.000Z",
  );
});

test("welcome comes first, congrats after three Lektionen, ended once per end date", () => {
  const seen = (...screens: TrialScreen[]) => new Set(screens);
  assert.equal(trialScreenFor({ status: "active", lessonsDone: 0, seen: seen() }), "welcome");
  assert.equal(trialScreenFor({ status: "active", lessonsDone: 2, seen: seen("welcome") }), null);
  assert.equal(trialScreenFor({ status: "active", lessonsDone: 3, seen: seen("welcome") }), "congrats");
  assert.equal(trialScreenFor({ status: "active", lessonsDone: 3, seen: seen("welcome", "congrats") }), null);
  assert.equal(trialScreenFor({ status: "ended", lessonsDone: 1, seen: seen("welcome") }), "ended");
  assert.equal(trialScreenFor({ status: "ended", lessonsDone: 1, seen: seen("ended") }), null);
  assert.notEqual(
    trialSeenKey({ userId: "u", endsAt: end }, "ended"),
    trialSeenKey({ userId: "u", endsAt: "2027-01-18T16:59:59.000Z" }, "ended"),
  );
});

test("the 19:00 run sends exactly two trial pushes", () => {
  const sent: string[] = [];
  for (let day = 0; day < 20; day += 1) {
    const run = new Date(Date.UTC(2026, 11, 28 + day, 12));
    const copy = trialReminderCopy(end, run);
    if (copy) sent.push(run.toISOString().slice(0, 10));
  }
  assert.deepEqual(sent, ["2027-01-08", "2027-01-11"]);
});
