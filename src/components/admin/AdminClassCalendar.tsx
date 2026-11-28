"use client";

import { useMemo, useState } from "react";
import type { ScheduleLevel } from "@/components/admin/AdminClassSchedule";
import { MaterialIcon } from "@/components/admin/AdminShell";
import { Badge, Button, CARD, Dialog, IconTile, formatCount } from "@/components/admin/AdminUi";
import {
  CLASS_FORMAT_LABEL,
  CLASS_WEEKDAY_LABEL,
  addScheduleDays,
  classCalendarState,
  classSessionDays,
  formatScheduleDay,
  isoWeekday,
  levelSlots,
  scheduleToday,
  type ClassCalendarState,
  type ClassSchedule,
} from "@/lib/class-schedule";
import { ADMIN_COLORS } from "@/lib/admin-tokens";

/** One colour per class, in list order. Repeats after twelve classes. */
const CLASS_COLORS = [
  "#1e40af",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#dc2626",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#ea580c",
  "#4f46e5",
  "#0d9488",
  "#a16207",
] as const;

const CELL_ENTRIES = 3;
const LAST_DAY = "9999-12-31";
const LABEL = "text-admin-label-sm uppercase text-admin-ink-subtle";
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export type CalendarClass = { key: string; label: string; schedule: ClassSchedule | null };

type ClassEntry = {
  key: string;
  label: string;
  color: string;
  schedule: ClassSchedule | null;
  state: ClassCalendarState;
  /** First and last class day of each level, by date. */
  days: Map<string, DayEntry>;
};

type DayEntry = { level: string; tag: "start" | "end" };

type CellEntry = { entry: ClassEntry; day: DayEntry };

type GapState = Extract<ClassCalendarState, { kind: "needs-dates" }>;
type GapEntry = ClassEntry & { state: GapState };

function needsDates(entry: ClassEntry): entry is GapEntry {
  return entry.state.kind === "needs-dates";
}

function monthOf(day: string): string {
  return day.slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, value - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

function monthTitle(month: string): string {
  const [year, value] = month.split("-").map(Number);
  return `${MONTH_NAMES[value - 1]} ${year}`;
}

/** Monday-first weeks covering the whole month. */
function monthGrid(month: string): string[] {
  const first = `${month}-01`;
  const start = addScheduleDays(first, 1 - isoWeekday(first));
  const last = addScheduleDays(`${shiftMonth(month, 1)}-01`, -1);
  const end = addScheduleDays(last, 7 - isoWeekday(last));
  const days: string[] = [];
  for (let day = start; day <= end; day = addScheduleDays(day, 1)) days.push(day);
  return days;
}

function classDays(schedule: ClassSchedule | null, levels: readonly ScheduleLevel[]): Map<string, DayEntry> {
  const days = new Map<string, DayEntry>();
  const first = schedule?.levels[0]?.startedOn;
  if (!schedule || !first) return days;
  const sessions = classSessionDays(schedule, levels, first, LAST_DAY);
  sessions.forEach((session, index) => {
    if (session.lektion === 1) {
      days.set(session.day, { level: session.level, tag: "start" });
    } else if (sessions[index + 1]?.level !== session.level) {
      days.set(session.day, { level: session.level, tag: "end" });
    }
  });
  return days;
}

function lektionenLeft(state: ClassCalendarState, totals: ReadonlyMap<string, number>): number | null {
  if (state.kind !== "active") return null;
  const { progress } = state;
  if (progress.kind === "running") return progress.total - progress.lektion + 1;
  if (progress.kind === "upcoming") return totals.get(progress.level) ?? null;
  return null;
}

function gapLine(state: GapState, levelLabel: (slug: string) => string) {
  switch (state.gap) {
    case "no-schedule":
      return "No schedule yet";
    case "no-levels":
      return "No level start date";
    case "no-weekdays":
      return state.progress?.kind === "no-weekdays"
        ? `${levelLabel(state.progress.level)} · no class days set`
        : "No class days set";
    case "no-next-level":
      return state.progress?.kind === "finished"
        ? `${levelLabel(state.progress.level)} finished ${formatScheduleDay(state.progress.finishedOn)} · add the next level`
        : "Add the next level";
  }
}

function statusLine(entry: ClassEntry, levelLabel: (slug: string) => string): string {
  const { state } = entry;
  if (state.kind === "needs-dates") return gapLine(state, levelLabel);
  const { progress } = state;
  if (progress.kind === "running") {
    return `Lektion ${progress.lektion}/${progress.total} · ${progress.total - progress.lektion + 1} left · ends ${formatScheduleDay(progress.endsOn)}`;
  }
  if (progress.kind === "upcoming") return `Starts ${formatScheduleDay(progress.startsOn)}`;
  if (state.kind === "active" && state.nextStart) {
    return `Done ${formatScheduleDay(progress.finishedOn)} · ${levelLabel(state.nextStart.level)} starts ${formatScheduleDay(state.nextStart.startedOn)}`;
  }
  return `Finished ${formatScheduleDay(progress.finishedOn)}`;
}

function currentLevel(state: ClassCalendarState): string | null {
  if (state.kind === "needs-dates") {
    const progress = state.progress;
    return progress && "level" in progress ? progress.level : null;
  }
  return state.progress.level;
}

function cellText(entry: ClassEntry, day: DayEntry, levelLabel: (slug: string) => string): string {
  return `${entry.label} · ${levelLabel(day.level)} ${day.tag === "start" ? "starts" : "ends"}`;
}

export function AdminClassCalendar({
  classes,
  levels,
  now,
  canEdit,
  onOpenClass,
}: {
  classes: readonly CalendarClass[];
  levels: readonly ScheduleLevel[];
  now: string;
  canEdit: boolean;
  /** `edit` opens the class with its schedule editor showing. */
  onOpenClass: (key: string, edit: boolean) => void;
}) {
  const todayHere = scheduleToday(null, new Date(now));
  const [month, setMonth] = useState(() => monthOf(todayHere));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(false);

  const labelByLevel = useMemo(() => new Map(levels.map((level) => [level.slug, level.label])), [levels]);
  const levelLabel = (slug: string) => labelByLevel.get(slug) ?? slug;
  const totals = useMemo(() => new Map(levels.map((level) => [level.slug, level.lektionen])), [levels]);

  const entries = useMemo<ClassEntry[]>(
    () =>
      [...classes]
        .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true, sensitivity: "base" }))
        .map((item, index) => {
          const today = scheduleToday(item.schedule?.format ?? null, new Date(now));
          return {
            key: item.key,
            label: item.label,
            color: CLASS_COLORS[index % CLASS_COLORS.length],
            schedule: item.schedule,
            state: classCalendarState(item.schedule, levels, today),
            days: classDays(item.schedule, levels),
          };
        }),
    [classes, levels, now],
  );

  const missing = entries.filter(needsDates);
  const active = entries
    .filter((entry) => entry.state.kind === "active")
    .sort((a, b) => (lektionenLeft(a.state, totals) ?? 999) - (lektionenLeft(b.state, totals) ?? 999));
  const finished = entries.filter((entry) => entry.state.kind === "finished");

  const grid = useMemo(() => monthGrid(month), [month]);
  const byDay = useMemo(() => {
    const map = new Map<string, CellEntry[]>();
    for (const day of grid) {
      const cell: CellEntry[] = [];
      for (const entry of entries) {
        const found = entry.days.get(day);
        if (found) cell.push({ entry, day: found });
      }
      cell.sort((a, b) => Number(a.day.tag === "end") - Number(b.day.tag === "end"));
      map.set(day, cell);
    }
    return map;
  }, [grid, entries]);

  const openEntry = entries.find((entry) => entry.key === openKey) ?? null;
  const selectedCell = selectedDay ? (byDay.get(selectedDay) ?? []) : [];

  function goToMonth(next: string) {
    setMonth(next);
    setSelectedDay(null);
  }

  if (entries.length === 0) {
    return (
      <section className={`${CARD} px-space-24 py-space-48 text-center`}>
        <p className="text-admin-body-md text-admin-ink-muted">No classes yet.</p>
      </section>
    );
  }

  return (
    <section aria-label="Class calendar" className="flex flex-col gap-space-20">
      <section aria-label="Where each class is" className={`${CARD} flex flex-col`}>
        <div className="flex items-center gap-space-8 px-space-16 py-space-12 sm:px-space-20">
          <IconTile icon="event_note" color={ADMIN_COLORS.emerald} />
          <h3 className={LABEL}>Classes</h3>
          <span className="ml-auto text-admin-body-sm text-admin-ink-subtle">
            {formatCount(active.length)} running
            {missing.length > 0 ? ` · ${formatCount(missing.length)} need dates` : ""}
          </span>
        </div>

        {missing.length > 0 ? (
          <div className="border-t border-admin-crimson-border bg-admin-crimson-wash/50">
            <p className="flex items-center gap-space-4 px-space-16 pt-space-12 text-admin-label-sm uppercase text-admin-crimson-ink sm:px-space-20">
              <MaterialIcon name="event_busy" className="text-[16px]" />
              Needs dates
            </p>
            <ul className="flex flex-col py-space-4">
              {missing.map((entry) => (
                <li key={entry.key}>
                  {entry.schedule?.source === "notion" ? (
                    <div className="flex flex-wrap items-center gap-x-space-12 gap-y-space-4 px-space-16 py-space-8 sm:px-space-20">
                      <ClassName entry={entry} />
                      <Badge tone="crimson">{gapLine(entry.state, levelLabel)}</Badge>
                      <span className="ml-auto text-admin-body-sm text-admin-ink-subtle">Fix in Notion, then sync</span>
                    </div>
                  ) : canEdit ? (
                    <button
                      type="button"
                      onClick={() => onOpenClass(entry.key, true)}
                      className="group flex w-full flex-wrap items-center gap-x-space-12 gap-y-space-4 px-space-16 py-space-8 text-left outline-none transition-colors hover:bg-admin-crimson-wash focus-visible:shadow-admin-focus sm:px-space-20"
                    >
                      <ClassName entry={entry} />
                      <Badge tone="crimson">{gapLine(entry.state, levelLabel)}</Badge>
                      <span className="ml-auto inline-flex items-center gap-space-4 text-admin-body-sm font-semibold text-admin-crimson-ink group-hover:underline">
                        Add dates
                        <MaterialIcon name="arrow_forward" className="text-[16px]" />
                      </span>
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-space-12 gap-y-space-4 px-space-16 py-space-8 sm:px-space-20">
                      <ClassName entry={entry} />
                      <Badge tone="crimson">{gapLine(entry.state, levelLabel)}</Badge>
                      <span className="ml-auto text-admin-body-sm text-admin-ink-subtle">Ask an admin to add dates</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {active.length > 0 ? (
          <ul className="flex flex-col border-t border-admin-hairline py-space-4">
            {active.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  onClick={() => setOpenKey(entry.key)}
                  className="flex w-full flex-wrap items-center gap-x-space-12 gap-y-space-4 px-space-16 py-space-8 text-left outline-none transition-colors hover:bg-admin-canvas focus-visible:shadow-admin-focus sm:px-space-20"
                >
                  <ClassName entry={entry} />
                  {currentLevel(entry.state) ? (
                    <Badge tone="emerald">{levelLabel(currentLevel(entry.state)!)}</Badge>
                  ) : null}
                  <span className="text-admin-body-sm tabular-nums text-admin-ink-muted">
                    {statusLine(entry, levelLabel)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {finished.length > 0 ? (
          <div className="border-t border-admin-hairline">
            <button
              type="button"
              aria-expanded={showFinished}
              onClick={() => setShowFinished((value) => !value)}
              className="flex w-full items-center gap-space-4 px-space-16 py-space-12 text-left text-admin-label-sm uppercase text-admin-ink-subtle outline-none hover:text-admin-ink focus-visible:shadow-admin-focus sm:px-space-20"
            >
              <MaterialIcon name={showFinished ? "expand_less" : "expand_more"} className="text-[16px]" />
              Finished · {formatCount(finished.length)}
            </button>
            {showFinished ? (
              <ul className="flex flex-col pb-space-4">
                {finished.map((entry) => (
                  <li key={entry.key}>
                    <button
                      type="button"
                      onClick={() => setOpenKey(entry.key)}
                      className="flex w-full flex-wrap items-center gap-x-space-12 gap-y-space-4 px-space-16 py-space-8 text-left outline-none transition-colors hover:bg-admin-canvas focus-visible:shadow-admin-focus sm:px-space-20"
                    >
                      <ClassName entry={entry} />
                      <span className="text-admin-body-sm text-admin-ink-subtle">{statusLine(entry, levelLabel)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>

      <section aria-label={monthTitle(month)} className={`${CARD} flex flex-col`}>
        <div className="flex flex-wrap items-center gap-space-8 px-space-16 py-space-12 sm:px-space-20">
          <IconTile icon="calendar_month" color={ADMIN_COLORS.cobalt} />
          <h3 className="font-admin-display text-admin-headline-md text-admin-ink">{monthTitle(month)}</h3>
          <div className="ml-auto flex items-center gap-space-4">
            <Button variant="ghost" onClick={() => goToMonth(monthOf(todayHere))} disabled={month === monthOf(todayHere)}>
              Today
            </Button>
            <Button variant="ghost" icon="chevron_left" aria-label="Previous month" onClick={() => goToMonth(shiftMonth(month, -1))} />
            <Button variant="ghost" icon="chevron_right" aria-label="Next month" onClick={() => goToMonth(shiftMonth(month, 1))} />
          </div>
        </div>

        <div className="grid grid-cols-7 border-t border-admin-hairline bg-admin-subtle">
          {CLASS_WEEKDAY_LABEL.map((label) => (
            <p key={label} className="px-space-4 py-space-8 text-center text-admin-label-sm uppercase text-admin-ink-subtle sm:px-space-8 sm:text-left">
              {label}
            </p>
          ))}
        </div>

        <div className="grid grid-cols-7">
          {grid.map((day) => {
            const cell = byDay.get(day) ?? [];
            const inMonth = monthOf(day) === month;
            const selected = day === selectedDay;
            const hidden = cell.length - CELL_ENTRIES;
            return (
              <div
                key={day}
                className={`relative min-h-14 border-t border-l border-admin-hairline p-space-4 first:border-l-0 sm:min-h-28 sm:p-space-8 [&:nth-child(7n+1)]:border-l-0 ${
                  inMonth ? "bg-admin-card" : "bg-admin-canvas"
                } ${selected ? "ring-2 ring-inset ring-admin-cobalt" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedDay(selected ? null : day)}
                  aria-label={`${formatScheduleDay(day)}, ${cell.length} ${cell.length === 1 ? "class" : "classes"}`}
                  aria-pressed={selected}
                  className="flex w-full flex-col items-center gap-space-4 rounded-admin-control outline-none focus-visible:shadow-admin-focus sm:w-auto sm:items-start"
                >
                  <span className={`text-admin-body-sm font-semibold tabular-nums ${inMonth ? "text-admin-ink" : "text-admin-ink-faint"}`}>
                    {Number(day.slice(8))}
                  </span>
                  {cell.length > 0 ? (
                    <span className="flex flex-wrap justify-center gap-0.5 sm:hidden" aria-hidden="true">
                      {cell.map(({ entry, day: item }) => (
                        <span
                          key={entry.key}
                          className="h-1.5 w-1.5 rounded-full border-[1.5px]"
                          style={{
                            borderColor: entry.color,
                            backgroundColor: item.tag === "start" ? entry.color : "transparent",
                          }}
                        />
                      ))}
                    </span>
                  ) : null}
                </button>

                {cell.length > 0 ? (
                  <ul className="mt-space-4 hidden flex-col gap-0.5 sm:flex">
                    {cell.slice(0, CELL_ENTRIES).map(({ entry, day: item }) => (
                      <li key={entry.key}>
                        <CellChip entry={entry} day={item} levelLabel={levelLabel} onOpen={() => setOpenKey(entry.key)} />
                      </li>
                    ))}
                    {hidden > 0 ? (
                      <li>
                        <button
                          type="button"
                          onClick={() => setSelectedDay(day)}
                          className="px-space-4 text-admin-body-sm font-semibold text-admin-cobalt outline-none hover:underline focus-visible:shadow-admin-focus"
                        >
                          +{hidden} more
                        </button>
                      </li>
                    ) : null}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>

        {selectedDay ? (
          <div className="border-t border-admin-hairline px-space-16 py-space-12 sm:px-space-20">
            <p className={`${LABEL} mb-space-8`}>{formatScheduleDay(selectedDay)}</p>
            {selectedCell.length === 0 ? (
              <p className="text-admin-body-sm text-admin-ink-subtle">No class on this day.</p>
            ) : (
              <ul className="flex flex-col gap-space-4">
                {selectedCell.map(({ entry, day: item }) => (
                  <li key={entry.key}>
                    <CellChip entry={entry} day={item} levelLabel={levelLabel} onOpen={() => setOpenKey(entry.key)} roomy />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>

      <Dialog
        open={openEntry !== null}
        onClose={() => setOpenKey(null)}
        title={openEntry?.label ?? ""}
        description={openEntry ? <ClassDetails entry={openEntry} levelLabel={levelLabel} totals={totals} /> : null}
        actions={
          <>
            <Button variant="ghost" onClick={() => setOpenKey(null)}>
              Close
            </Button>
            {openEntry ? (
              <Button
                variant="primary"
                icon="arrow_forward"
                onClick={() => {
                  setOpenKey(null);
                  onOpenClass(openEntry.key, false);
                }}
              >
                Open class
              </Button>
            ) : null}
          </>
        }
      />
    </section>
  );
}

function ClassName({ entry }: { entry: ClassEntry }) {
  return (
    <span className="flex min-w-0 items-center gap-space-8 font-semibold text-admin-ink">
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} aria-hidden="true" />
      <span className="truncate">{entry.label}</span>
    </span>
  );
}

function CellChip({
  entry,
  day,
  levelLabel,
  onOpen,
  roomy = false,
}: {
  entry: ClassEntry;
  day: DayEntry;
  levelLabel: (slug: string) => string;
  onOpen: () => void;
  roomy?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={cellText(entry, day, levelLabel)}
      className={`flex w-full min-w-0 items-center gap-space-4 rounded-[3px] border-l-[3px] text-left text-admin-ink outline-none transition-[filter] hover:brightness-95 focus-visible:shadow-admin-focus ${
        roomy ? "px-space-8 py-space-4 text-admin-body-sm" : "px-space-4 py-0.5 text-[12px] leading-4"
      }`}
      style={{ borderLeftColor: entry.color, backgroundColor: `${entry.color}17` }}
    >
      <span className="min-w-0 flex-1 truncate">
        {entry.label} · {levelLabel(day.level)}
      </span>
      <span
        className={`shrink-0 rounded-[3px] px-1 text-[10px] font-bold uppercase leading-4 text-white ${
          day.tag === "start" ? "bg-admin-emerald" : "bg-admin-amber"
        }`}
      >
        {day.tag === "start" ? "Start" : "End"}
      </span>
    </button>
  );
}

function ClassDetails({
  entry,
  levelLabel,
  totals,
}: {
  entry: ClassEntry;
  levelLabel: (slug: string) => string;
  totals: ReadonlyMap<string, number>;
}) {
  const { state, schedule } = entry;
  const level = currentLevel(state);
  const left = lektionenLeft(state, totals);
  const { progress } = state;
  const rows: { label: string; value: string }[] = [];
  if (level) rows.push({ label: "Level", value: levelLabel(level) });
  if (progress?.kind === "running") {
    rows.push({ label: "Lektion", value: `${progress.lektion} of ${progress.total}` });
    rows.push({ label: "Next class", value: formatScheduleDay(progress.nextOn) });
    rows.push({ label: "Ends", value: formatScheduleDay(progress.endsOn) });
  } else if (progress?.kind === "upcoming") {
    rows.push({ label: "Starts", value: formatScheduleDay(progress.startsOn) });
  } else if (progress?.kind === "finished") {
    rows.push({ label: "Finished", value: formatScheduleDay(progress.finishedOn) });
  }
  if (left !== null) rows.push({ label: "Left", value: `${left} ${left === 1 ? "Lektion" : "Lektionen"}` });
  if (state.kind === "active" && state.nextStart) {
    rows.push({
      label: "Next level",
      value: `${levelLabel(state.nextStart.level)} · ${formatScheduleDay(state.nextStart.startedOn)}`,
    });
  }
  if (schedule?.format) rows.push({ label: "Where", value: CLASS_FORMAT_LABEL[schedule.format] });
  const slots = schedule ? levelSlots(schedule, schedule.levels.find((entry) => entry.level === level) ?? null) : [];
  if (slots.length > 0) {
    rows.push({
      label: "Days",
      value: slots.map((slot) => `${CLASS_WEEKDAY_LABEL[slot.weekday - 1]}${slot.start ? ` ${slot.start}` : ""}`).join(" · "),
    });
  }
  if (schedule?.source === "notion") rows.push({ label: "Source", value: "Notion" });

  return (
    <div className="flex flex-col gap-space-12">
      {state.kind === "needs-dates" ? (
        <p className="rounded-admin-control border border-admin-crimson-border bg-admin-crimson-wash px-space-12 py-space-8 text-admin-body-sm text-admin-crimson-ink">
          {gapLine(state, levelLabel)}
        </p>
      ) : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-space-16 gap-y-space-8 text-admin-body-sm">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className={LABEL}>{row.label}</dt>
            <dd className="tabular-nums text-admin-ink">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
