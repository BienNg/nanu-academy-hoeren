/**
 * Free trial: the first three Lektionen of A1.1 for 14 days.
 *
 * A trial is not a `level_access` grant. It lives in `trial_granted_at` and
 * `trial_ends_at` on user_progress, and stops counting once the learner has any
 * CEFR level. `trial_ends_at` stays empty until the learner first opens the
 * app after the grant, so nobody loses days before they start.
 *
 * No imports, so the node tests can compile this file.
 */

export const TRIAL_LEVEL_SLUG = "a1-1";
export const TRIAL_CHAPTER_SLUGS: readonly string[] = ["lektion-1", "lektion-2", "lektion-3"];
export const TRIAL_DAYS = 14;
export const TRIAL_EXTEND_DAYS = 7;

/** From nanunana-tiengduc.com. */
export const TRIAL_CONTACT = {
  messenger: "https://m.me/100573835262458",
  zalo: "https://zalo.me/84862934989",
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Vietnam is UTC+7 all year. Trial days are counted there. */
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Days since the epoch on the Vietnamese calendar. */
function vietnamDay(at: Date): number {
  return Math.floor((at.getTime() + VIETNAM_OFFSET_MS) / DAY_MS);
}

/** The last second of the Vietnamese day `days` after `from`. */
export function trialEndAfter(from: Date, days = TRIAL_DAYS): Date {
  return new Date((vietnamDay(from) + days + 1) * DAY_MS - VIETNAM_OFFSET_MS - 1000);
}

/** An extension counts from the current end, or from today when the trial is already over. */
export function extendedTrialEnd(endsAt: string | null, now: Date): Date {
  const end = endsAt ? Date.parse(endsAt) : Number.NaN;
  const from = Number.isFinite(end) && end > now.getTime() ? new Date(end) : now;
  return trialEndAfter(from, TRIAL_EXTEND_DAYS);
}

/** Calendar days left in Vietnam. 0 on the last day. */
export function trialDaysLeft(endsAt: string, now: Date): number {
  return Math.max(0, vietnamDay(new Date(endsAt)) - vietnamDay(now));
}

/** "11/01/2027", the last day of the trial in Vietnam. */
export function trialEndLabel(endsAt: string): string {
  const [year, month, day] = new Date(Date.parse(endsAt) + VIETNAM_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
    .split("-");
  return `${day}/${month}/${year}`;
}

export function trialDaysLabel(daysLeft: number): string {
  return daysLeft <= 0 ? "Hôm nay là ngày cuối" : `Còn ${daysLeft} ngày`;
}

export type TrialRecord = {
  grantedAt: string | null;
  endsAt: string | null;
  /** CEFR slugs only. Any of them means a paying student. */
  levels: readonly string[];
};

export type TrialState = "none" | "waiting" | "active" | "ended";

/** "waiting": granted, but the learner has not opened the app since. */
export function trialState(record: TrialRecord, now: Date): TrialState {
  if (!record.grantedAt || record.levels.length > 0) return "none";
  if (!record.endsAt) return "waiting";
  return Date.parse(record.endsAt) > now.getTime() ? "active" : "ended";
}

/** What the learner's screens need. Null everywhere means "not a trial learner". */
export type TrialView = {
  userId: string;
  status: "active" | "ended";
  endsAt: string;
  daysLeft: number;
};

export function isTrialChapter(levelSlug: string, chapterSlug: string): boolean {
  return levelSlug === TRIAL_LEVEL_SLUG && TRIAL_CHAPTER_SLUGS.includes(chapterSlug);
}

/** Whether a running trial opens this level, or this Lektion when one is named. */
export function trialOpens(
  trial: Pick<TrialView, "status"> | null,
  levelSlug: string,
  chapterSlug?: string,
): boolean {
  if (trial?.status !== "active" || levelSlug !== TRIAL_LEVEL_SLUG) return false;
  return chapterSlug === undefined || isTrialChapter(levelSlug, chapterSlug);
}

export type TrialScreen = "welcome" | "congrats" | "ended";

/** The full-screen step to show when the map opens, or null. */
export function trialScreenFor(input: {
  status: TrialView["status"];
  lessonsDone: number;
  seen: ReadonlySet<TrialScreen>;
}): TrialScreen | null {
  if (input.status === "ended") return input.seen.has("ended") ? null : "ended";
  if (!input.seen.has("welcome")) return "welcome";
  if (input.lessonsDone >= TRIAL_CHAPTER_SLUGS.length && !input.seen.has("congrats")) return "congrats";
  return null;
}

/** Remembered per device. The end date is in the "ended" key, so an extended trial can end again. */
export function trialSeenKey(trial: Pick<TrialView, "userId" | "endsAt">, screen: TrialScreen): string {
  const base = `nanu-trial:${trial.userId}:${screen}`;
  return screen === "ended" ? `${base}:${trial.endsAt}` : base;
}

/** The push for today's evening run, or null. It goes out 3 days before the end and on the last day. */
export function trialReminderCopy(
  endsAt: string,
  now: Date,
): { title: string; body: string; url: string } | null {
  if (Date.parse(endsAt) <= now.getTime()) return null;
  const daysLeft = trialDaysLeft(endsAt, now);
  if (daysLeft === 3) {
    return {
      title: "Còn 3 ngày học thử",
      body: "Hoàn thành 3 bài đầu tiên trước khi hết hạn nhé.",
      url: "/",
    };
  }
  if (daysLeft === 0) {
    return {
      title: "Hôm nay là ngày học thử cuối cùng",
      body: "Học nốt hôm nay, hoặc nhắn NaNu để học tiếp.",
      url: "/",
    };
  }
  return null;
}
