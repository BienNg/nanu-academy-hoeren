"use client";

import { useState, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { loadStoppedStudents, type ContinuationWindow } from "@/app/admin/range-data";
import { MaterialIcon } from "@/components/admin/AdminShell";
import {
  Badge,
  CARD,
  ChartPanel,
  ChartTooltip,
  Drawer,
  KpiTile,
  ScopeChips,
  SectionHeading,
  TablePanel,
  formatCount,
} from "@/components/admin/AdminUi";
import {
  REGULAR_DAYS_PER_WEEK,
  RENEWAL_GRACE_DAYS,
  STOPPED_DAYS,
  type ContinuationReport,
  type RenewalRate,
  type StoppedLesson,
  type StoppedStudent,
} from "@/lib/admin-learning";
import { ADMIN_COLORS } from "@/lib/admin-tokens";

const PAID = ADMIN_COLORS.emerald;
const LOST = ADMIN_COLORS.crimson;
const LOST_SOFT = ADMIN_COLORS.crimsonBorder;

/** Lektionen in the "Most students stop here" list. */
const WORST_SHOWN = 8;
/** Of those, how many are drawn in full crimson, here and in the level list. */
const WORST_MARKED = 3;

type Lesson = StoppedLesson & { levelLabel: string };
type StudentList = StoppedStudent[] | "loading" | "error";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const UPDATED = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Ho_Chi_Minh",
});

function pct(rate: number | null): string {
  return rate == null ? "—" : `${Math.round(rate * 100)}%`;
}

function ofTotal({ continued, total }: RenewalRate): string {
  return `${formatCount(continued)} of ${formatCount(total)}`;
}

function students(count: number): string {
  return `${formatCount(count)} ${count === 1 ? "student" : "students"}`;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-space-16 py-space-24 text-admin-body-sm text-admin-ink-muted sm:px-space-20">{children}</p>;
}

function RateRow({ label, detail, rate }: { label: string; detail?: string; rate: RenewalRate }) {
  return (
    <li className="flex flex-col gap-space-8 px-space-16 py-space-12 sm:px-space-20">
      <div className="flex items-baseline justify-between gap-space-12">
        <span className="min-w-0 text-admin-body-md font-semibold text-admin-ink">
          {label}
          {detail ? <span className="block text-admin-body-sm font-normal text-admin-ink-subtle">{detail}</span> : null}
        </span>
        <span className="shrink-0 text-right">
          <span className="text-admin-body-md font-semibold tabular-nums text-admin-ink">{pct(rate.rate)}</span>
          <span className="block text-admin-body-sm tabular-nums text-admin-ink-subtle">{ofTotal(rate)}</span>
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-admin-subtle" aria-hidden="true">
        <div className="h-full rounded-full" style={{ width: `${(rate.rate ?? 0) * 100}%`, backgroundColor: PAID }} />
      </div>
    </li>
  );
}

function MonthChart({ months }: { months: ContinuationReport["renewal"]["months"] }) {
  const data = months.map((month) => ({ ...month, value: Math.round((month.rate ?? 0) * 100) }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 20, right: 8, left: 0, bottom: 0 }} barCategoryGap="20%">
        <CartesianGrid stroke={ADMIN_COLORS.grid} vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fill: ADMIN_COLORS.axis, fontSize: 11 }}
          tickLine={false}
          axisLine={{ stroke: ADMIN_COLORS.grid }}
          interval="preserveStartEnd"
        />
        <YAxis
          domain={[0, 100]}
          ticks={[0, 25, 50, 75, 100]}
          width={40}
          tick={{ fill: ADMIN_COLORS.axis, fontSize: 11 }}
          tickLine={false}
          axisLine={false}
          tickFormatter={(value: number) => `${value}%`}
        />
        <Tooltip
          cursor={{ fill: ADMIN_COLORS.subtle }}
          content={({ active, payload }) => {
            const month = payload?.[0]?.payload as (typeof data)[number] | undefined;
            if (!month) return null;
            return (
              <ChartTooltip
                active={active}
                label={`Levels that ended in ${month.label}`}
                payload={[
                  { name: "Continued", value: pct(month.rate), color: PAID },
                  { name: "Students", value: ofTotal(month), color: PAID },
                ]}
              />
            );
          }}
        />
        <Bar dataKey="value" fill={PAID} radius={[4, 4, 0, 0]} maxBarSize={56}>
          <LabelList
            dataKey="value"
            position="top"
            fill={ADMIN_COLORS.inkMuted}
            fontSize={11}
            formatter={(value) => `${Number(value)}%`}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** One Lektion as a button that opens its students. The bar is relative to the largest count in the list. */
function LessonRow({
  lesson,
  title,
  max,
  marked,
  onOpen,
}: {
  lesson: Lesson;
  title: string;
  max: number;
  marked: boolean;
  onOpen: (lesson: Lesson) => void;
}) {
  const none = lesson.stopped === 0;
  return (
    <li>
      <button
        type="button"
        disabled={none}
        onClick={() => onOpen(lesson)}
        className="flex w-full flex-col gap-space-4 px-space-16 py-space-8 text-left outline-none transition-colors enabled:hover:bg-admin-canvas focus-visible:bg-admin-canvas focus-visible:shadow-admin-focus sm:px-space-20"
      >
        <span className="flex w-full items-baseline justify-between gap-space-12">
          <span className="flex min-w-0 flex-wrap items-center gap-x-space-8 gap-y-0.5">
            <span className={`text-admin-body-md ${none ? "text-admin-ink-subtle" : "font-semibold text-admin-ink"}`}>
              {title}
            </span>
            {lesson.last ? <Badge>Last Lektion</Badge> : null}
          </span>
          <span className="shrink-0 text-admin-body-sm tabular-nums text-admin-ink-subtle">
            <span className={`font-semibold ${marked ? "text-admin-crimson-ink" : "text-admin-ink"}`}>
              {formatCount(lesson.stopped)}
            </span>{" "}
            of {formatCount(lesson.reached)} · {pct(lesson.rate)}
          </span>
        </span>
        <span className="block h-2 w-full overflow-hidden rounded-full bg-admin-subtle" aria-hidden="true">
          <span
            className="block h-full rounded-full"
            style={{
              width: `${(lesson.stopped / Math.max(1, max)) * 100}%`,
              backgroundColor: marked ? LOST : LOST_SOFT,
            }}
          />
        </span>
      </button>
    </li>
  );
}

function StoppedDrawer({
  lesson,
  list,
  onRetry,
  onClose,
}: {
  lesson: Lesson | null;
  list: StudentList | undefined;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <Drawer
      open={lesson != null}
      onClose={onClose}
      title={lesson ? `${lesson.levelLabel} · ${lesson.label}` : ""}
      subtitle={lesson ? `${students(lesson.stopped)} stopped here` : undefined}
    >
      {list === "error" ? (
        <div className="flex flex-wrap items-center justify-between gap-space-8 px-space-20 py-space-16 text-admin-body-sm text-admin-crimson-ink">
          Could not load the students.
          <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-2">
            Try again
          </button>
        </div>
      ) : list === "loading" || !list ? (
        <div className="flex flex-col gap-space-12 px-space-20 py-space-16" aria-busy="true" aria-label="Loading students">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-10 animate-pulse rounded-admin-control bg-admin-subtle" />
          ))}
        </div>
      ) : (
        <ul className="divide-y divide-admin-hairline">
          {list.map((student, index) => (
            <li key={`${student.name}-${index}`} className="flex items-center justify-between gap-space-12 px-space-20 py-space-12">
              <span className="min-w-0">
                <span className="block break-words text-admin-body-md font-semibold text-admin-ink">{student.name}</span>
                <span className="block break-words text-admin-body-sm text-admin-ink-subtle">
                  {student.className ?? "No class"}
                </span>
              </span>
              <span className="shrink-0 text-right text-admin-body-sm text-admin-ink-muted">
                <span className="block text-admin-ink-subtle">Last active</span>
                {DAY.format(new Date(`${student.lastDay}T00:00:00Z`))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

function RenewalSection({ renewal }: { renewal: ContinuationReport["renewal"] }) {
  const { overall, regular, irregular, deciding, leftOut, ungrouped } = renewal;
  return (
    <section aria-labelledby="continuation-paid" className="flex flex-col gap-space-12">
      <SectionHeading
        id="continuation-paid"
        icon="moving"
        title="Who continues to the next level"
        color={PAID}
        meta={`Counted ${RENEWAL_GRACE_DAYS} days after a level ends`}
      />
      <div className="grid grid-cols-1 gap-space-16 sm:grid-cols-2 xl:grid-cols-4 2xl:gap-space-20">
        <KpiTile
          icon="moving"
          label="Continue overall"
          value={pct(overall.rate)}
          color={PAID}
          progress={overall.rate ?? 0}
          caption={overall.total ? `${ofTotal(overall)} finished levels led to a later one.` : "No level has been over long enough yet."}
        />
        <KpiTile
          icon="event_repeat"
          label="Regular app users"
          value={pct(regular.rate)}
          color={PAID}
          progress={regular.rate ?? 0}
          caption={`${ofTotal(regular)} who practiced ${REGULAR_DAYS_PER_WEEK} or more days a week continued.`}
        />
        <KpiTile
          icon="event_busy"
          label="Everyone else"
          value={pct(irregular.rate)}
          color={ADMIN_COLORS.amber}
          progress={irregular.rate ?? 0}
          caption={`${ofTotal(irregular)} who practiced less than that, or never, continued.`}
        />
        <KpiTile
          icon="hourglass_top"
          label="Still deciding"
          value={formatCount(deciding.total)}
          color={ADMIN_COLORS.cobalt}
          caption={`Level ended under ${RENEWAL_GRACE_DAYS} days ago. ${formatCount(deciding.continued)} already have the next one.`}
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-space-16 xl:grid-cols-2 2xl:gap-space-20">
        <TablePanel
          icon="fitness_center"
          color={PAID}
          title="By app practice"
          hint="Average practice days a week while the level was running."
          footer={
            ungrouped > 0
              ? `${formatCount(ungrouped)} more changed class, so the start of their level is unknown and they are in no group.`
              : undefined
          }
        >
          {regular.total + irregular.total > 0 ? (
            <ul className="divide-y divide-admin-hairline">
              {renewal.groups.map((group) => (
                <RateRow key={group.key} label={group.label} rate={group} />
              ))}
            </ul>
          ) : (
            <Note>No finished level to compare yet.</Note>
          )}
        </TablePanel>
        <TablePanel icon="school" color={PAID} title="By level" hint="Students who have a later level, of those whose class finished this one.">
          {renewal.levels.length > 0 ? (
            <ul className="divide-y divide-admin-hairline">
              {renewal.levels.map((level) => (
                <RateRow
                  key={level.slug}
                  label={`${level.label} to ${level.nextLabel}`}
                  detail={level.deciding > 0 ? `${formatCount(level.deciding)} still deciding` : undefined}
                  rate={level}
                />
              ))}
            </ul>
          ) : (
            <Note>No class has finished a level yet.</Note>
          )}
        </TablePanel>
      </div>

      {renewal.months.length > 0 ? (
        <ChartPanel
          icon="calendar_month"
          color={PAID}
          title="By month"
          hint="Share who continued, by the month their level ended."
        >
          <MonthChart months={renewal.months} />
        </ChartPanel>
      ) : null}

      {leftOut.total > 0 ? (
        <p className="flex items-start gap-space-8 text-admin-body-sm text-admin-ink-subtle">
          <MaterialIcon name="info" className="text-[18px]" />
          <span>
            Left out of every rate: {formatCount(leftOut.total)} student levels with no end date in the class schedule, or
            that ended before the app was in use. {formatCount(leftOut.continued)} of them have a later level.
          </span>
        </p>
      ) : null}
    </section>
  );
}

function DropOffSection({ dropOff }: { dropOff: ContinuationReport["dropOff"] }) {
  const lessons: Lesson[] = dropOff.levels.flatMap((level) =>
    level.lessons.map((lesson) => ({ ...lesson, levelLabel: level.label })),
  );
  const worst = lessons
    .filter((lesson) => lesson.stopped > 0)
    .sort((a, b) => b.stopped - a.stopped || b.rate - a.rate)
    .slice(0, WORST_SHOWN);
  const marked = new Set(worst.slice(0, WORST_MARKED).map((lesson) => lesson.key));

  const [picked, setPicked] = useState<string | null>(null);
  const level =
    dropOff.levels.find((item) => item.slug === picked) ??
    [...dropOff.levels].sort((a, b) => b.stopped - a.stopped)[0];

  const [open, setOpen] = useState<Lesson | null>(null);
  const [lists, setLists] = useState<Record<string, StudentList>>({});
  const load = (key: string) => {
    setLists((current) => ({ ...current, [key]: "loading" }));
    void loadStoppedStudents(key)
      .catch(() => null)
      .then((list) => setLists((current) => ({ ...current, [key]: list ?? "error" })));
  };
  const openLesson = (lesson: Lesson) => {
    setOpen(lesson);
    const list = lists[lesson.key];
    if (!list || list === "error") load(lesson.key);
  };

  return (
    <section aria-labelledby="continuation-drop-off" className="flex flex-col gap-space-12">
      <SectionHeading
        id="continuation-drop-off"
        icon="trending_down"
        title="Where students stop"
        color={LOST}
        meta={`Stopped = no finished part for ${STOPPED_DAYS} days`}
      />
      <div className="grid grid-cols-1 gap-space-16 sm:grid-cols-2 xl:grid-cols-4 2xl:gap-space-20">
        <KpiTile
          icon="person_off"
          label="Stopped partway"
          value={formatCount(dropOff.stopped)}
          color={LOST}
          caption="Quiet, with parts of their level still open."
        />
        <KpiTile
          icon="bolt"
          label="Active"
          value={formatCount(dropOff.active)}
          color={PAID}
          caption={`Used the app in the last ${STOPPED_DAYS} days.`}
        />
        <KpiTile
          icon="task_alt"
          label="Finished their level"
          value={formatCount(dropOff.finishedLevel)}
          color={ADMIN_COLORS.cobalt}
          caption="Quiet, but every part is done. Not counted as stopped."
        />
        <KpiTile
          icon="block"
          label="Never started"
          value={formatCount(dropOff.neverStarted)}
          color={ADMIN_COLORS.amber}
          caption="Course access, but no practice at all."
        />
      </div>

      {level ? (
        <div className="grid grid-cols-1 items-start gap-space-16 xl:grid-cols-2 2xl:gap-space-20">
          <TablePanel
            icon="trending_down"
            color={LOST}
            title="Most students stop here"
            hint="The last Lektion they worked on, of everyone who reached it. Click one for the names."
            footer={
              dropOff.unknownLesson > 0
                ? `${students(dropOff.unknownLesson)} stopped at a Lektion the app did not record.`
                : undefined
            }
          >
            {worst.length > 0 ? (
              <ol className="divide-y divide-admin-hairline">
                {worst.map((lesson) => (
                  <LessonRow
                    key={lesson.key}
                    lesson={lesson}
                    title={`${lesson.levelLabel} · ${lesson.label}`}
                    max={worst[0].stopped}
                    marked={marked.has(lesson.key)}
                    onOpen={openLesson}
                  />
                ))}
              </ol>
            ) : (
              <Note>Nobody has stopped partway through a level.</Note>
            )}
          </TablePanel>
          <TablePanel icon="format_list_numbered" color={LOST} title="Every Lektion" hint="In course order, one level at a time.">
            <div className="overflow-x-auto border-b border-admin-hairline px-space-16 py-space-12 sm:px-space-20">
              <ScopeChips
                label="Level"
                icon="school"
                ariaLabel="Level shown"
                value={level.slug}
                options={dropOff.levels.map((item) => ({ key: item.slug, label: item.label, count: formatCount(item.stopped) }))}
                onSelect={setPicked}
              />
            </div>
            <ol className="divide-y divide-admin-hairline">
              {level.lessons.map((lesson) => (
                <LessonRow
                  key={lesson.key}
                  lesson={{ ...lesson, levelLabel: level.label }}
                  title={lesson.label}
                  max={Math.max(...level.lessons.map((item) => item.stopped))}
                  marked={marked.has(lesson.key)}
                  onOpen={openLesson}
                />
              ))}
            </ol>
          </TablePanel>
        </div>
      ) : (
        <div className={CARD}>
          <Note>No student has finished a part yet.</Note>
        </div>
      )}

      <StoppedDrawer
        lesson={open}
        list={open ? lists[open.key] : undefined}
        onRetry={() => open && load(open.key)}
        onClose={() => setOpen(null)}
      />
    </section>
  );
}

function LoadingBoard() {
  return (
    <div className="flex flex-col gap-space-16" aria-busy="true" aria-label="Loading continuation stats">
      <div className="grid grid-cols-1 gap-space-16 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className={`${CARD} h-40 animate-pulse bg-admin-subtle/60`} />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-space-16 xl:grid-cols-2">
        <div className={`${CARD} h-80 animate-pulse bg-admin-subtle/60`} />
        <div className={`${CARD} h-80 animate-pulse bg-admin-subtle/60`} />
      </div>
    </div>
  );
}

/** Renewals and drop-off for the whole school, all time. Null while loading. */
export function AdminContinuation({ window, onRetry }: { window: ContinuationWindow | null; onRetry: () => void }) {
  if (!window) return <LoadingBoard />;
  if (window.status !== "ready") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-space-12 rounded-admin-card border border-admin-crimson-border bg-admin-crimson-wash px-space-20 py-space-16 text-admin-body-sm text-admin-crimson-ink">
        {window.status === "setup"
          ? "This tab needs a database function. Run supabase/admin_progress_reads.sql in the Supabase SQL Editor, then try again."
          : "Could not load the continuation stats."}
        <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-2">
          Try again
        </button>
      </div>
    );
  }
  const { report } = window;
  return (
    // A refresh starts over, so names loaded for the old numbers are dropped.
    <div key={report.generatedAt} className="flex flex-col gap-space-32">
      <p className="text-admin-body-sm text-admin-ink-subtle">
        All time · {students(report.students)} with course access · Updated{" "}
        {UPDATED.format(new Date(report.generatedAt))}, Vietnam time. Recalculated once a day, or when you press Refresh.
      </p>
      <RenewalSection renewal={report.renewal} />
      <DropOffSection dropOff={report.dropOff} />
    </div>
  );
}
