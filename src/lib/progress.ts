/** Shared progress model — localStorage + cloud sync. */

import { maxClipsPerPracticePart, MAX_PRACTICE_CARDS } from "./practice-deck";
import type { OrderSourceClip } from "./sentence-order";
import {
  mergeWorldProgress,
  normalizeWorldProgress,
  type WorldProgress,
  type WorldStageProgress,
} from "./grammar-world-progress";

export const STORAGE_KEY = "nanu-horen-progress";

/** The level whose Lektionen were stored under their bare slug before keys named the level. */
const BARE_LEARN_KEY_LEVEL = "a1-1";

/**
 * Key of a CEFR Lektion in `progress.learn`. Every level has a "lektion-1",
 * so a bare slug would share one entry across levels: finishing A1.1
 * Lektion 1 would mark A1.2 Lektion 1 done. A1.1 keeps its bare slugs, since
 * stored progress uses them; every other level is "<level>/<lektion>".
 */
export function cefrLearnKey(levelSlug: string, chapterSlug: string): string {
  return levelSlug === BARE_LEARN_KEY_LEVEL ? chapterSlug : `${levelSlug}/${chapterSlug}`;
}

/** Study is the first full study pass. Practice is the first full listening pass. */
export type LessonFinishSide = "study" | "practice";

/** Faces shown in the classmate stack. The caption still counts everyone. */
export const CLASSMATE_FACE_LIMIT = 5;

export type ClassmateFace = {
  name: string;
  image: string | null;
  /** First-pass stamp of the side this face finished. Missing on older payloads. */
  finishedAt?: string;
};

export type ClassmateFinish = {
  total: number;
  people: ClassmateFace[];
};

/** First-pass stamp for one Lektion, or null when that side is not finished. */
export function lessonFinishStamp(
  learn: unknown,
  lessonKey: string,
  side: LessonFinishSide,
): string | null {
  if (!learn || typeof learn !== "object") return null;
  const entry = (learn as Record<string, unknown>)[lessonKey];
  if (!entry || typeof entry !== "object") return null;
  const value = (entry as Record<string, unknown>)[side === "study" ? "studyCompletedAt" : "completedAt"];
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

/**
 * Newest finish first. `rows` are already limited to one class and one
 * lesson side.
 */
export function classmateFinishFromStamps(
  rows: readonly { name: string; image: string | null; finishedAt: string }[],
  limit = CLASSMATE_FACE_LIMIT,
): ClassmateFinish {
  const ordered = rows
    .filter((row) => row.name.trim().length > 0 && Number.isFinite(Date.parse(row.finishedAt)))
    .slice()
    .sort((left, right) => {
      const byTime = right.finishedAt.localeCompare(left.finishedAt);
      return byTime === 0 ? left.name.localeCompare(right.name, "vi") : byTime;
    });
  return {
    total: ordered.length,
    people: ordered
      .slice(0, Math.max(0, limit))
      .map(({ name, image, finishedAt }) => ({ name, image, finishedAt })),
  };
}

/** Line on the lesson start card. One or two names, otherwise a count. */
export function classmatePathCaption(finish: ClassmateFinish): string | null {
  if (finish.total <= 0) return null;
  const [first, second] = finish.people;
  if (finish.total === 1 && first) return `${first.name} đã xong`;
  if (finish.total === 2 && first && second) return `${first.name} và ${second.name} đã xong`;
  return `${finish.total} bạn đã xong`;
}

/** Line after a part. Names the two most recent classmates, then the rest. */
export function classmateDoneCaption(finish: ClassmateFinish): string | null {
  if (finish.total <= 0) return null;
  const [first, second] = finish.people;
  if (finish.total === 1 && first) return `${first.name} vừa xong bài này.`;
  if (finish.total === 2 && first && second) return `${first.name} và ${second.name} vừa xong bài này.`;
  if (first && second) {
    return `${first.name}, ${second.name} và ${finish.total - 2} bạn nữa vừa xong bài này.`;
  }
  return `${finish.total} bạn vừa xong bài này.`;
}

/** Line under the classmates step heading. Counts you in once you have finished too. */
export function classmateJoinCaption(finish: ClassmateFinish, youFinished: boolean): string | null {
  if (finish.total <= 0) return null;
  const [first] = finish.people;
  const others = finish.total === 1 && first ? first.name : `${finish.total} bạn cùng lớp`;
  return youFinished ? `Bạn và ${others} đã xong bài này.` : `${others} đã xong bài này.`;
}

/** How long ago a classmate finished, e.g. "5 phút trước". Null when the stamp is unreadable. */
export function finishedAgoLabel(finishedAt: string | undefined, now: number): string | null {
  const at = finishedAt ? Date.parse(finishedAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "Vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  return `${Math.floor(hours / 24)} ngày trước`;
}

export function readClassmateFinish(value: unknown): ClassmateFinish | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { total?: unknown; people?: unknown };
  const total = record.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total <= 0 || total > 500) return null;
  if (!Array.isArray(record.people)) return null;
  const people: ClassmateFace[] = [];
  for (const person of record.people) {
    if (people.length >= CLASSMATE_FACE_LIMIT) break;
    if (!person || typeof person !== "object") continue;
    const name = (person as { name?: unknown }).name;
    const image = (person as { image?: unknown }).image;
    const finishedAt = (person as { finishedAt?: unknown }).finishedAt;
    if (typeof name !== "string") continue;
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 80) continue;
    people.push({
      name: trimmed,
      image: typeof image === "string" && image.length > 0 && image.length <= 2048 ? image : null,
      ...(typeof finishedAt === "string" && finishedAt.length <= 40 && Number.isFinite(Date.parse(finishedAt))
        ? { finishedAt }
        : {}),
    });
  }
  if (people.length === 0) return null;
  return { total, people };
}
export const LEGACY_PROGRESS_PREFIX = "nanu-progress-";

/** Fallback continue target when no totals / progress are available. */
export const CONTINUE_BERUF_SLUG = "restaurantfachkraft";

const GRANT_EMAIL_MAX = 254;

/** Lowercased email used as the key for a grant made before sign-up. */
export function normalizeGrantEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized || normalized.length > GRANT_EMAIL_MAX) return null;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(normalized)) return null;
  if (normalized.includes("..")) return null;
  return normalized;
}

/**
 * Courses to store when a pre-unlock is claimed at sign-in.
 * A new account, or one returning after deletion, takes the grant as-is.
 * An account that already exists keeps its courses and gains the new ones.
 */
export function levelAccessAfterPreUnlock(
  current: readonly string[],
  pending: readonly string[],
  replace: boolean,
): string[] {
  if (replace) {
    const slugs: string[] = [];
    for (const slug of pending) {
      if (!slugs.includes(slug)) slugs.push(slug);
    }
    return slugs;
  }
  const merged = [...current];
  for (const slug of pending) {
    if (!merged.includes(slug)) merged.push(slug);
  }
  return merged;
}

export type InterviewProgress = {
  /**
   * 0-based catalog position of the next unseen clip.
   * Kept in sync with `completedClipIds.length` so resume UI stays accurate
   * even when the practice queue is reshuffled.
   */
  currentClipIndex: number;
  /** Clip ids already answered correctly — skipped when the student continues. */
  completedClipIds: string[];
  /**
   * ISO timestamp of the first full pass through the catalog. Once set it is
   * never cleared: the chapter stays marked as completed and every later visit
   * is a review session in random order.
   */
  completedAt?: string;
};

export type LearnProgress = InterviewProgress & {
  /** Number of fully completed runs for this Lektion (first pass + replays). */
  runCount: number;
  /**
   * Clip ids completed in the current run.
   * Written only when a whole listening part finishes, so a session that
   * ends mid-part resumes at the start of that part.
   */
  runCompletedClipIds: string[];
  /**
   * Clip ids in the order of the current randomized run.
   * Absent on the ordered first pass, and cleared when a run finishes.
   */
  runClipOrder?: string[];
  /** Clip ids the student has already reviewed in the current study pass. */
  reviewedClipIds: string[];
  /** Number of fully completed study passes (first pass + replays). */
  studyRunCount: number;
  /**
   * ISO timestamp of the first full study pass. Once set it is never cleared,
   * so Study stays completed even after the student starts another pass.
   */
  studyCompletedAt?: string;
  /**
   * Keys of practice parts finished on a CEFR trail. A part's cards can belong
   * to clips that are only completed by a later part, so the part itself is
   * stored. A key no longer matches once that part's cards change.
   */
  practicePartKeys?: string[];
  /**
   * Finished grammar study and practice parts, as "<topicId>:<partKey>".
   * Like practice parts, a key stops matching once that part's content changes.
   */
  grammarPartKeys?: string[];
  /**
   * ISO timestamp of a passed jump test that completed this Lektion. Once set
   * it is kept, so admins can tell a skipped Lektion from a worked one.
   */
  skippedAt?: string;
  /**
   * Clips and videos the jump marked done. Empty lists mean that side was
   * already finished. Absent on skips saved before this was stored.
   */
  jumpSkip?: JumpSkip;
  /**
   * Next part of a replay, once a finished node has been started again.
   * Part 1 is omitted. Keys are `s`/`p` plus the node number, or `gs`/`gp`
   * plus a grammar topic id.
   */
  replayParts?: Record<string, number>;
};

const REPLAY_PART_KEY = /^(?:[sp]\d{1,2}|(?:gs|gp):[a-z0-9]+(?:-[a-z0-9]+)*)$/;

export function studyReplayKey(node: number): string {
  return `s${node}`;
}

export function practiceReplayKey(node: number): string {
  return `p${node}`;
}

export function grammarReplayKey(kind: "study" | "practice", topicId: string): string {
  return `${kind === "study" ? "gs" : "gp"}:${topicId}`;
}

/** 1-based part a finished node should open. Missing or stale values start at part 1. */
export function replayPartOf(
  parts: Record<string, number> | undefined,
  key: string,
  partCount: number,
): number {
  const count = Math.max(1, partCount);
  const value = parts?.[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 2) return 1;
  return Math.min(value, count);
}

function normalizeReplayParts(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const [key, part] of Object.entries(value as Record<string, unknown>)) {
    if (!REPLAY_PART_KEY.test(key)) continue;
    if (typeof part !== "number" || !Number.isInteger(part) || part < 2 || part > 99) continue;
    out[key] = part;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function replayPartsField(
  parts: Record<string, number> | undefined,
): { replayParts: Record<string, number> } | Record<string, never> {
  return parts ? { replayParts: parts } : {};
}

function withoutReplayKeys(
  parts: Record<string, number> | undefined,
  drop: (key: string) => boolean,
): Record<string, number> | undefined {
  if (!parts) return undefined;
  const next: Record<string, number> = {};
  for (const [key, value] of Object.entries(parts)) {
    if (!drop(key)) next[key] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function mergeReplayParts(
  left: Record<string, number> | undefined,
  right: Record<string, number> | undefined,
): Record<string, number> | undefined {
  return normalizeReplayParts({ ...left, ...right, ...Object.fromEntries(
    [...new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})])].map((key) => [
      key,
      Math.max(left?.[key] ?? 1, right?.[key] ?? 1),
    ]),
  ) });
}

/** Remember the next part of a replay, or clear it when the review finishes. Part 1 is not stored. */
export function noteLearnReplayPart(
  progress: StoredProgress,
  chapterSlug: string,
  key: string,
  part: number | null,
): StoredProgress {
  const entry = progress.learn[chapterSlug];
  if (!entry || !REPLAY_PART_KEY.test(key)) return progress;
  const replayParts = { ...(entry.replayParts ?? {}) };
  if (part == null || part <= 1) delete replayParts[key];
  else replayParts[key] = part;
  const nextParts = Object.keys(replayParts).length > 0 ? replayParts : undefined;
  if (!nextParts && !entry.replayParts) return progress;
  const next: LearnProgress = { ...entry };
  if (nextParts) next.replayParts = nextParts;
  else delete next.replayParts;
  return withLearnEntry(progress, chapterSlug, next);
}

/** What a passed jump filled in. Nodes built from these clips are the ones it skipped. */
export type JumpSkip = {
  studyClipIds: string[];
  practiceClipIds: string[];
  videoKeys: string[];
};

function emptyLearnProgress(): LearnProgress {
  return {
    currentClipIndex: 0,
    completedClipIds: [],
    runCount: 0,
    runCompletedClipIds: [],
    reviewedClipIds: [],
    studyRunCount: 0,
  };
}

export type LessonVideoProgress = {
  /** Seconds to resume from. */
  positionSeconds: number;
  /** ISO timestamp of the last position or watched-state write. Newer wins on merge. */
  updatedAt: string;
  /** Set when the learner marks the video watched. Cleared when they undo it. */
  watchedAt?: string;
};

export type LessonVideoStatus = "not-started" | "in-progress" | "watched";

/**
 * Finished work on one UTC day. The admin dashboard places timestamped events on Vietnam days; this bucket stays the UTC date it was saved under.
 * Clip, exercise, video, and active-time totals are filled from visits and
 * kept when a visit ages out, so the student card and the overview share them.
 */
export type DayActivity = {
  studyRuns: number;
  practiceRuns: number;
  clips?: number;
  exercises?: number;
  videoSeconds?: number;
  activeSeconds?: number;
};

/** One study clip reviewed during a visit. */
export type VisitClip = {
  lessonKey: string;
  clipId: string;
};

/** Playback accumulated while the YouTube player was actually playing. */
export type VisitVideo = {
  key: string;
  title: string;
  seconds: number;
  leftAtSeconds: number;
  watched: boolean;
  durationSeconds?: number;
};

/** Correct dictation answers and finished listening runs, per lesson. */
export type VisitExerciseLesson = {
  lessonKey: string;
  completed: number;
  fullRuns: number;
  /** Trail practice parts finished. Absent on visits saved before parts were counted. */
  parts?: number;
};

/** A jump test finished in this visit. A later pass replaces an earlier miss. */
export type VisitJump = {
  lessonKey: string;
  passed: boolean;
};

/** The onboarding tour finished, or was skipped because something it points at was missing. */
export type VisitOnboarding = {
  at: string;
  outcome: "completed" | "skipped";
  /** Why it was skipped. Absent on a completed tour. */
  reasons?: string[];
};

/**
 * A study or practice part the learner opened and left before it finished.
 * Finished parts stay on clips and exercise lessons; this is only the stop.
 */
export type VisitLeftSession = {
  lessonKey: string;
  kind: "study" | "practice";
  partNumber: number;
  partCount: number;
  /** Clips finished in this part before leaving. The open clip is not counted. */
  clipsDone: number;
  clipCount: number;
  startedAt: string;
  stoppedAt: string;
};

/**
 * One period the app was open and visible. Patched in place by heartbeats.
 * History starts when this ships: nothing here is rebuilt from older snapshots.
 */
export type Visit = {
  id: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  lessons: string[];
  clips: VisitClip[];
  exercisesCompleted: number;
  listeningRuns: number;
  videos: VisitVideo[];
  exerciseLessons?: VisitExerciseLesson[];
  /** Study or practice parts opened and left before the part finished. */
  leftSessions?: VisitLeftSession[];
  /** Jump tests finished in this visit, one per Lektion. */
  jumps?: VisitJump[];
  /** Onboarding outcomes in this visit. Not study: an idle visit stays idle. */
  onboarding?: VisitOnboarding[];
  wrongAttempts?: number;
  /** Phone or desktop, and whether this launch was the installed app. */
  client?: VisitClient;
  /** Install-prompt taps in this visit, oldest first. Not study. */
  pwaPrompts?: VisitPwaPrompt[];
};

/** How this visit was opened. A tablet counts as a phone. */
export type VisitClient = {
  device: "phone" | "desktop";
  surface: "pwa" | "browser";
};

/** One tap on the install prompt, or the browser dialog that followed Cài đặt. */
export type VisitPwaPromptKind = "install" | "installed" | "cancelled" | "later";

export type VisitPwaPrompt = {
  at: string;
  kind: VisitPwaPromptKind;
};

/**
 * One admin deletion. Stored on the progress document so a device that still
 * has the old snapshot cannot merge it back. A clear is applied while either
 * side has not acknowledged it; later work on that scope is kept.
 */
export type AdminLearnErase = {
  key: string;
  clipIds: string[];
  study: boolean;
  listening: boolean;
};

export type AdminInterviewErase = {
  slug: string;
  /** null removes the whole Ausbildung track. */
  clipIds: string[] | null;
};

export type AdminProgressClear = {
  id: string;
  at: string;
  scope: "all" | "scoped";
  learn?: AdminLearnErase[];
  videoKeys?: string[];
  /** Prefixes end with `/` so `lektion-1` does not match `lektion-10`. */
  videoPrefixes?: string[];
  interview?: AdminInterviewErase[];
  /** Visit keys: `a1-1/lektion-4` or `interview/koch`. */
  visitLessons?: string[];
  visitStudy?: boolean;
  visitListening?: boolean;
  visitVideo?: boolean;
  /** Removes every grammar world stage and summit. */
  grammarWorld?: boolean;
  /** Topic ids whose stages are removed. */
  grammarTopics?: string[];
  /** Area ids whose summit flags are removed. */
  grammarAreas?: string[];
};

export type StoredProgress = {
  interview: Record<string, InterviewProgress>;
  learn: Record<string, LearnProgress>;
  /** Resume point and watched state, keyed by level/chapter/youtube id. */
  videos: Record<string, LessonVideoProgress>;
  /** Consecutive practice days ending on `lastPracticeDate`. */
  streakDays: number;
  /** ISO date (YYYY-MM-DD, local calendar) of the last practice day. */
  lastPracticeDate?: string;
  /** Local calendar days the learner practiced. The streak is derived from this. */
  practiceDates?: string[];
  /** IANA zone used to name those days, so the server uses the same calendar. */
  streakTimeZone?: string;
  /** Per UTC day (`YYYY-MM-DD`). Older days are dropped on save. */
  activity?: Record<string, DayActivity>;
  /** Recent app-open periods. Capped at 60 visits or 90 days. */
  visits?: Visit[];
  /** First time we saw the installed app, or Chrome reported an accepted install. */
  pwaInstalledAt?: string;
  /** Grammar world stages and summits. See grammar-world.ts. */
  grammarWorld?: WorldProgress;
  /** Admin deletions. The learner app cannot add or remove these. */
  adminClears?: AdminProgressClear[];
  /** Clear ids already applied on this snapshot. */
  adminClearAck?: string[];
};

export type BerufProgressSummary = {
  berufSlug: string;
  href: `/interview/${string}`;
  currentClipIndex: number;
  completedCount: number;
  totalClips: number;
  percent: number;
};

export type ContinueLearning = BerufProgressSummary;

export type ContinueLevelCatalogChapter = {
  slug: string;
  label: string;
  clipCount: number;
  videoIds: string[];
  /** The Lektion has grammar nodes, which complete it like clips do. */
  hasGrammar?: boolean;
  /** Key in `progress.learn` (see cefrLearnKey). Defaults to the slug. */
  progressKey?: string;
};

export type ContinueLevelCatalogEntry = {
  level: string;
  slug: string;
  chapters: ContinueLevelCatalogChapter[];
};

export type ContinueLevelLearning = {
  levelSlug: string;
  levelLabel: string;
  chapterSlug: string;
  chapterLabel: string;
  href: `/learn/${string}/${string}`;
  currentChapterIndex: number;
  totalChapters: number;
  completedChapters: number;
  percent: number;
};

export const DEFAULT_PROGRESS: StoredProgress = {
  interview: {
    [CONTINUE_BERUF_SLUG]: {
      currentClipIndex: 0,
      completedClipIds: [],
    },
  },
  learn: {},
  videos: {},
  streakDays: 0,
};

export function isInterviewProgress(value: unknown): value is InterviewProgress {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.currentClipIndex === "number" &&
    Array.isArray(record.completedClipIds)
  );
}

function normalizeEntry(entry: InterviewProgress): InterviewProgress {
  const normalized: InterviewProgress = {
    currentClipIndex: Math.max(0, entry.currentClipIndex),
    completedClipIds: entry.completedClipIds.filter(
      (id): id is string => typeof id === "string",
    ),
  };
  if (typeof entry.completedAt === "string") {
    normalized.completedAt = entry.completedAt;
  }
  return normalized;
}

function normalizeLearnEntry(entry: InterviewProgress): LearnProgress {
  const normalized = normalizeEntry(entry);
  const record = entry as InterviewProgress & {
    runCount?: unknown;
    runCompletedClipIds?: unknown;
    runClipOrder?: unknown;
    reviewedClipIds?: unknown;
    studyRunCount?: unknown;
    studyCompletedAt?: unknown;
    practicePartKeys?: unknown;
    grammarPartKeys?: unknown;
    replayParts?: unknown;
    skippedAt?: unknown;
    jumpSkip?: unknown;
  };

  const studyCompletedAt =
    typeof record.studyCompletedAt === "string" ? record.studyCompletedAt : undefined;
  const skippedAt =
    typeof record.skippedAt === "string" && record.skippedAt.length > 0
      ? record.skippedAt
      : undefined;
  const runClipOrder = Array.isArray(record.runClipOrder)
    ? record.runClipOrder.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      )
    : [];
  const practicePartKeys = Array.isArray(record.practicePartKeys)
    ? unionIds(
        record.practicePartKeys.filter(
          (key): key is string => typeof key === "string" && key.length > 0,
        ),
        [],
      )
    : [];
  const grammarPartKeys = Array.isArray(record.grammarPartKeys)
    ? unionIds(
        record.grammarPartKeys.filter(
          (key): key is string => typeof key === "string" && key.length > 0,
        ),
        [],
      )
    : [];

  return {
    ...normalized,
    runCount:
      typeof record.runCount === "number" && record.runCount >= 0
        ? Math.floor(record.runCount)
        : normalized.completedAt
          ? 1
          : 0,
    runCompletedClipIds: Array.isArray(record.runCompletedClipIds)
      ? record.runCompletedClipIds.filter(
          (id): id is string => typeof id === "string",
        )
      : [],
    ...(runClipOrder.length > 0 ? { runClipOrder } : {}),
    reviewedClipIds: Array.isArray(record.reviewedClipIds)
      ? record.reviewedClipIds.filter(
          (id): id is string => typeof id === "string",
        )
      : [],
    studyRunCount:
      typeof record.studyRunCount === "number" && record.studyRunCount >= 0
        ? Math.floor(record.studyRunCount)
        : studyCompletedAt
          ? 1
          : 0,
    ...(studyCompletedAt ? { studyCompletedAt } : {}),
    ...(practicePartKeys.length > 0 ? { practicePartKeys } : {}),
    ...(grammarPartKeys.length > 0 ? { grammarPartKeys } : {}),
    ...replayPartsField(normalizeReplayParts(record.replayParts)),
    ...(skippedAt ? { skippedAt } : {}),
    ...jumpSkipField(skippedAt ? normalizeJumpSkip(record.jumpSkip) : undefined),
  };
}

function jumpSkipField(jumpSkip: JumpSkip | undefined): { jumpSkip: JumpSkip } | Record<string, never> {
  return jumpSkip ? { jumpSkip } : {};
}

function normalizeJumpSkip(value: unknown): JumpSkip | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const ids = (field: unknown): string[] =>
    Array.isArray(field)
      ? unionIds(
          field.filter((id): id is string => typeof id === "string" && id.length > 0),
          [],
        )
      : [];
  const jumpSkip: JumpSkip = {
    studyClipIds: ids(record.studyClipIds),
    practiceClipIds: ids(record.practiceClipIds),
    videoKeys: ids(record.videoKeys),
  };
  return jumpSkip;
}

function normalizeTrack(
  parsed: unknown,
  defaults: Record<string, InterviewProgress>,
): Record<string, InterviewProgress> {
  const track: Record<string, InterviewProgress> = structuredClone(defaults);
  if (parsed && typeof parsed === "object") {
    for (const [slug, entry] of Object.entries(parsed)) {
      if (isInterviewProgress(entry)) {
        track[slug] = normalizeEntry(entry);
      }
    }
  }
  return track;
}

function normalizeLearnTrack(
  parsed: unknown,
): Record<string, LearnProgress> {
  const track: Record<string, LearnProgress> = {};
  if (parsed && typeof parsed === "object") {
    for (const [slug, entry] of Object.entries(parsed)) {
      if (isInterviewProgress(entry)) {
        track[slug] = normalizeLearnEntry(entry);
      }
    }
  }
  return track;
}

function normalizeVideoEntry(value: unknown): LessonVideoProgress | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const position = record.positionSeconds;
  const positionSeconds =
    typeof position === "number" && Number.isFinite(position)
      ? Math.min(86_400, Math.max(0, position))
      : 0;
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : "";
  const entry: LessonVideoProgress = { positionSeconds, updatedAt };
  if (typeof record.watchedAt === "string" && record.watchedAt.length > 0) {
    entry.watchedAt = record.watchedAt;
  }
  if (!entry.watchedAt && positionSeconds === 0 && updatedAt.length === 0) {
    return null;
  }
  return entry;
}

function normalizeVideos(parsed: unknown): Record<string, LessonVideoProgress> {
  const videos: Record<string, LessonVideoProgress> = {};
  if (!parsed || typeof parsed !== "object") return videos;
  for (const [key, entry] of Object.entries(parsed)) {
    if (!key) continue;
    const normalized = normalizeVideoEntry(entry);
    if (normalized) videos[key] = normalized;
  }
  return videos;
}

export function parseProgress(raw: string | null): StoredProgress {
  if (!raw) return structuredClone(DEFAULT_PROGRESS);
  try {
    const parsed = JSON.parse(raw) as Partial<StoredProgress>;
    return normalizeProgress(parsed);
  } catch {
    return structuredClone(DEFAULT_PROGRESS);
  }
}

const CLEAR_KEEP = 40;
const CLEAR_ID = /^[A-Za-z0-9-]{8,80}$/;

function clearText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return "";
  return text;
}

function clearIdList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    const id = clearText(item, 180);
    if (!id || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= max) break;
  }
  return ids;
}

function normalizeOneClear(value: unknown): AdminProgressClear | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = clearText(record.id, 80);
  const at = clearText(record.at, 40);
  if (!CLEAR_ID.test(id) || Number.isNaN(Date.parse(at))) return null;
  if (record.scope === "all") return { id, at, scope: "all" };
  if (record.scope !== "scoped") return null;

  const learn: AdminLearnErase[] = [];
  if (Array.isArray(record.learn)) {
    for (const item of record.learn) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const key = clearText(entry.key, 120);
      if (!key) continue;
      learn.push({
        key,
        clipIds: clearIdList(entry.clipIds, 400),
        study: entry.study === true,
        listening: entry.listening === true,
      });
      if (learn.length >= 80) break;
    }
  }

  const interview: AdminInterviewErase[] = [];
  if (Array.isArray(record.interview)) {
    for (const item of record.interview) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const slug = clearText(entry.slug, 80);
      if (!slug) continue;
      interview.push({
        slug,
        clipIds: entry.clipIds === null ? null : clearIdList(entry.clipIds, 400),
      });
      if (interview.length >= 20) break;
    }
  }

  const videoKeys = clearIdList(record.videoKeys, 80);
  const videoPrefixes = clearIdList(record.videoPrefixes, 40).filter((prefix) => prefix.endsWith("/"));
  const visitLessons = clearIdList(record.visitLessons, 80);
  const grammarTopics = clearIdList(record.grammarTopics, 80);
  const grammarAreas = clearIdList(record.grammarAreas, 40);
  const clear: AdminProgressClear = {
    id,
    at,
    scope: "scoped",
    ...(learn.length ? { learn } : {}),
    ...(videoKeys.length ? { videoKeys } : {}),
    ...(videoPrefixes.length ? { videoPrefixes } : {}),
    ...(interview.length ? { interview } : {}),
    ...(visitLessons.length ? { visitLessons } : {}),
    ...(record.visitStudy === true ? { visitStudy: true } : {}),
    ...(record.visitListening === true ? { visitListening: true } : {}),
    ...(record.visitVideo === true ? { visitVideo: true } : {}),
    ...(record.grammarWorld === true ? { grammarWorld: true } : {}),
    ...(grammarTopics.length ? { grammarTopics } : {}),
    ...(grammarAreas.length ? { grammarAreas } : {}),
  };
  if (
    !clear.learn &&
    !clear.videoKeys &&
    !clear.videoPrefixes &&
    !clear.interview &&
    !clear.visitLessons &&
    !clear.grammarWorld &&
    !clear.grammarTopics &&
    !clear.grammarAreas
  ) {
    return null;
  }
  return clear;
}

function normalizeAdminClears(value: unknown): AdminProgressClear[] {
  if (!Array.isArray(value)) return [];
  const clears: AdminProgressClear[] = [];
  for (const item of value) {
    const clear = normalizeOneClear(item);
    if (!clear || clears.some((entry) => entry.id === clear.id)) continue;
    clears.push(clear);
  }
  return clears.slice(-CLEAR_KEEP);
}

function normalizeAdminClearAck(value: unknown, clears: readonly AdminProgressClear[]): string[] {
  if (!Array.isArray(value) || clears.length === 0) return [];
  const ids = new Set(clears.map((clear) => clear.id));
  const ack: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !ids.has(item) || ack.includes(item)) continue;
    ack.push(item);
  }
  return ack;
}

export function normalizeProgress(
  parsed: Partial<StoredProgress> | null | undefined,
): StoredProgress {
  const interview = normalizeTrack(parsed?.interview, DEFAULT_PROGRESS.interview);
  const learn = normalizeLearnTrack(parsed?.learn);
  const videos = normalizeVideos(parsed?.videos);
  const activity = normalizeActivity(parsed?.activity);
  const visits = normalizeVisits(parsed?.visits);
  const pwaInstalledAt = earlierIso(
    readPwaInstalledAt(parsed?.pwaInstalledAt),
    installedAtFromVisits(visits),
  );
  const adminClears = normalizeAdminClears(parsed?.adminClears);
  const adminClearAck = normalizeAdminClearAck(parsed?.adminClearAck, adminClears);
  const grammarWorld = normalizeWorldProgress(parsed?.grammarWorld);

  return applyVisitRetention(
    {
      interview,
      learn,
      videos,
      streakDays:
        typeof parsed?.streakDays === "number" && parsed.streakDays >= 0
          ? parsed.streakDays
          : DEFAULT_PROGRESS.streakDays,
      lastPracticeDate:
        typeof parsed?.lastPracticeDate === "string"
          ? parsed.lastPracticeDate
          : undefined,
      ...(practiceDatesFrom(parsed?.practiceDates).length
        ? { practiceDates: practiceDatesFrom(parsed?.practiceDates) }
        : {}),
      ...(validTimeZone(parsed?.streakTimeZone)
        ? { streakTimeZone: validTimeZone(parsed?.streakTimeZone) }
        : {}),
      ...(activity ? { activity } : {}),
      ...(visits.length > 0 ? { visits } : {}),
      ...(pwaInstalledAt ? { pwaInstalledAt } : {}),
      ...(grammarWorld ? { grammarWorld } : {}),
      ...(adminClears.length ? { adminClears } : {}),
      ...(adminClearAck.length ? { adminClearAck } : {}),
    },
    new Date(),
  );
}

function mergeEntry(
  left: InterviewProgress | undefined,
  right: InterviewProgress | undefined,
): InterviewProgress {
  const completedClipIds = Array.from(
    new Set([
      ...(left?.completedClipIds ?? []),
      ...(right?.completedClipIds ?? []),
    ]),
  );
  const merged: InterviewProgress = {
    currentClipIndex: Math.max(
      left?.currentClipIndex ?? 0,
      right?.currentClipIndex ?? 0,
      completedClipIds.length,
    ),
    completedClipIds,
  };

  // Completion is permanent, so the earliest timestamp from either side wins.
  const timestamps = [left?.completedAt, right?.completedAt].filter(
    (value): value is string => typeof value === "string",
  );
  if (timestamps.length > 0) {
    merged.completedAt = timestamps.sort()[0];
  }

  return merged;
}

function mergeTrack(
  a: Record<string, InterviewProgress> | undefined,
  b: Record<string, InterviewProgress> | undefined,
): Record<string, InterviewProgress> {
  const slugs = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const track: Record<string, InterviewProgress> = {};
  for (const slug of slugs) {
    track[slug] = mergeEntry(a?.[slug], b?.[slug]);
  }
  return track;
}

function unionIds(left: readonly string[], right: readonly string[]): string[] {
  return Array.from(new Set([...left, ...right]));
}

type RunCursor = { order: string[]; done: string[] };

/** Completed ids count only inside the stored shuffle. Ids with no order are not a cursor. */
function runCursor(entry: LearnProgress | undefined): RunCursor {
  const order = entry?.runClipOrder ?? [];
  if (order.length === 0) return { order: [], done: [] };
  const done = new Set(entry?.runCompletedClipIds ?? []);
  return { order: [...order], done: order.filter((id) => done.has(id)) };
}

function sameRunOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/**
 * One shuffle plus the parts finished inside it.
 * A higher run count owns the cursor. Equal counts keep an in-progress
 * shuffle, and do not fold another snapshot's finished-pass ids into it.
 */
function mergeRunCursors(
  left: LearnProgress | undefined,
  right: LearnProgress | undefined,
  leftCount: number,
  rightCount: number,
): RunCursor {
  if (leftCount !== rightCount) {
    const ahead = leftCount > rightCount ? left : right;
    const cursor = runCursor(ahead);
    if (cursor.order.length === 0) return { order: [], done: [] };
    return cursor;
  }

  const a = runCursor(left);
  const b = runCursor(right);
  if (a.order.length === 0) return b;
  if (b.order.length === 0) return a;
  if (sameRunOrder(a.order, b.order)) {
    const done = new Set([...a.done, ...b.done]);
    return { order: a.order, done: a.order.filter((id) => done.has(id)) };
  }

  const aComplete = a.done.length === a.order.length;
  const bComplete = b.done.length === b.order.length;
  if (aComplete !== bComplete) return aComplete ? b : a;
  return a.done.length >= b.done.length ? a : b;
}

function mergeLearnEntry(
  left: LearnProgress | undefined,
  right: LearnProgress | undefined,
): LearnProgress {
  const mergedBase = mergeEntry(left, right);
  const reviewedClipIds = unionIds(
    left?.reviewedClipIds ?? [],
    right?.reviewedClipIds ?? [],
  );
  const studyStamps = [left?.studyCompletedAt, right?.studyCompletedAt].filter(
    (value): value is string => typeof value === "string",
  );
  const leftCount = left?.runCount ?? 0;
  const rightCount = right?.runCount ?? 0;
  const runCount = Math.max(leftCount, rightCount);
  const cursor = mergeRunCursors(left, right, leftCount, rightCount);
  const runCompletedClipIds = cursor.done;
  const runClipOrder = cursor.order.length > 0 ? cursor.order : undefined;
  const practicePartKeys = unionIds(
    left?.practicePartKeys ?? [],
    right?.practicePartKeys ?? [],
  );
  const grammarPartKeys = unionIds(left?.grammarPartKeys ?? [], right?.grammarPartKeys ?? []);
  const skipStamps = [left?.skippedAt, right?.skippedAt].filter(
    (value): value is string => typeof value === "string",
  );
  const skippedAt = skipStamps.sort()[0];
  const jumpSkip = [left, right]
    .filter((entry) => entry?.skippedAt === skippedAt)
    .map((entry) => entry?.jumpSkip)
    .find((skip): skip is JumpSkip => Boolean(skip));

  return {
    ...mergedBase,
    currentClipIndex: runCompletedClipIds.length,
    runCount,
    runCompletedClipIds,
    reviewedClipIds,
    studyRunCount: Math.max(left?.studyRunCount ?? 0, right?.studyRunCount ?? 0),
    ...(studyStamps.length > 0
      ? { studyCompletedAt: studyStamps.sort()[0] }
      : {}),
    ...(runClipOrder && runClipOrder.length > 0 ? { runClipOrder } : {}),
    ...(practicePartKeys.length > 0 ? { practicePartKeys } : {}),
    ...(grammarPartKeys.length > 0 ? { grammarPartKeys } : {}),
    ...replayPartsField(mergeReplayParts(left?.replayParts, right?.replayParts)),
    ...(skippedAt ? { skippedAt } : {}),
    ...jumpSkipField(jumpSkip),
  };
}

function mergeLearnTrack(
  a: Record<string, LearnProgress> | undefined,
  b: Record<string, LearnProgress> | undefined,
): Record<string, LearnProgress> {
  const slugs = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const track: Record<string, LearnProgress> = {};
  for (const slug of slugs) {
    track[slug] = mergeLearnEntry(a?.[slug], b?.[slug]);
  }
  return track;
}

function mergeVideoEntry(
  left: LessonVideoProgress | undefined,
  right: LessonVideoProgress | undefined,
): LessonVideoProgress | undefined {
  if (!left) return right;
  if (!right) return left;
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt > right.updatedAt ? left : right;
  }

  const watchedAt = [left.watchedAt, right.watchedAt]
    .filter((value): value is string => typeof value === "string")
    .sort()[0];
  return {
    positionSeconds: Math.max(left.positionSeconds, right.positionSeconds),
    updatedAt: left.updatedAt,
    ...(watchedAt ? { watchedAt } : {}),
  };
}

function mergeVideos(
  a: Record<string, LessonVideoProgress> | undefined,
  b: Record<string, LessonVideoProgress> | undefined,
): Record<string, LessonVideoProgress> {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const videos: Record<string, LessonVideoProgress> = {};
  for (const key of keys) {
    const merged = mergeVideoEntry(a?.[key], b?.[key]);
    if (merged) videos[key] = merged;
  }
  return videos;
}

/** Merge two progress snapshots — union of completions, keep farthest index. */
export function mergeProgress(
  a: StoredProgress,
  b: StoredProgress,
): StoredProgress {
  const interview = mergeTrack(a.interview, b.interview);
  const learn = mergeLearnTrack(a.learn, b.learn);
  const videos = mergeVideos(a.videos, b.videos);

  const practiceDates = [
    ...new Set([...collectPracticeDates(a), ...collectPracticeDates(b)]),
  ].sort();
  const lastPracticeDate = practiceDates.at(-1);
  const streakTimeZone = mergedStreakTimeZone(a, b);

  const activity = mergeActivity(a.activity, b.activity);
  const visits = mergeVisits(a.visits, b.visits);
  const pwaInstalledAt = earlierIso(
    earlierIso(readPwaInstalledAt(a.pwaInstalledAt), readPwaInstalledAt(b.pwaInstalledAt)),
    installedAtFromVisits(visits),
  );
  const grammarWorld = mergeWorldProgress(a.grammarWorld, b.grammarWorld);

  const merged = applyVisitRetention(
    {
      interview,
      learn,
      videos,
      streakDays: lastPracticeDate
        ? streakEndingOn(new Set(practiceDates), lastPracticeDate)
        : 0,
      ...(lastPracticeDate ? { lastPracticeDate } : {}),
      ...(practiceDates.length ? { practiceDates } : {}),
      ...(streakTimeZone ? { streakTimeZone } : {}),
      ...(activity ? { activity } : {}),
      ...(visits.length > 0 ? { visits } : {}),
      ...(pwaInstalledAt ? { pwaInstalledAt } : {}),
      ...(grammarWorld ? { grammarWorld } : {}),
    },
    new Date(),
  );

  const clears = unionAdminClears(a.adminClears, b.adminClears);
  if (clears.length === 0) return merged;

  const ackA = new Set(a.adminClearAck ?? []);
  const ackB = new Set(b.adminClearAck ?? []);
  const pending = clears.filter((clear) => !ackA.has(clear.id) || !ackB.has(clear.id));
  const ordered = [
    ...pending.filter((clear) => clear.scope === "all"),
    ...pending.filter((clear) => clear.scope !== "all"),
  ];
  let next = merged;
  for (const clear of ordered) next = applyAdminProgressClear(next, clear);
  return normalizeProgress({
    ...next,
    adminClears: clears,
    adminClearAck: clears.map((clear) => clear.id),
  });
}

function unionAdminClears(
  left: readonly AdminProgressClear[] | undefined,
  right: readonly AdminProgressClear[] | undefined,
): AdminProgressClear[] {
  const clears: AdminProgressClear[] = [];
  for (const clear of [...(left ?? []), ...(right ?? [])]) {
    if (clears.some((entry) => entry.id === clear.id)) continue;
    clears.push(clear);
  }
  return clears.slice(-CLEAR_KEEP);
}

function withoutIds(ids: readonly string[], drop: ReadonlySet<string>): string[] {
  return ids.filter((id) => !drop.has(id));
}

function learnSliceIsEmpty(entry: LearnProgress): boolean {
  return (
    entry.completedClipIds.length === 0 &&
    entry.runCompletedClipIds.length === 0 &&
    (entry.runClipOrder?.length ?? 0) === 0 &&
    entry.reviewedClipIds.length === 0 &&
    (entry.practicePartKeys?.length ?? 0) === 0 &&
    (entry.grammarPartKeys?.length ?? 0) === 0 &&
    !entry.replayParts &&
    entry.runCount === 0 &&
    entry.studyRunCount === 0 &&
    !entry.completedAt &&
    !entry.studyCompletedAt &&
    !entry.skippedAt
  );
}

function eraseLearnSlice(progress: StoredProgress, slice: AdminLearnErase): StoredProgress {
  const current = progress.learn[slice.key];
  if (!current || (!slice.study && !slice.listening) || slice.clipIds.length === 0) return progress;
  const drop = new Set(slice.clipIds);
  const nextEntry: LearnProgress = { ...current };
  if (slice.listening) {
    nextEntry.completedClipIds = withoutIds(current.completedClipIds, drop);
    nextEntry.runCompletedClipIds = withoutIds(current.runCompletedClipIds, drop);
    const order = current.runClipOrder ? withoutIds(current.runClipOrder, drop) : [];
    if (order.length > 0) nextEntry.runClipOrder = order;
    else delete nextEntry.runClipOrder;
    delete nextEntry.completedAt;
    delete nextEntry.skippedAt;
    delete nextEntry.jumpSkip;
    // Part keys do not name their clips, so erased practice drops every finished part.
    delete nextEntry.practicePartKeys;
    delete nextEntry.grammarPartKeys;
    const practiceReplay = withoutReplayKeys(nextEntry.replayParts, (key) =>
      /^p\d/.test(key) || key.startsWith("gp:"),
    );
    if (practiceReplay) nextEntry.replayParts = practiceReplay;
    else delete nextEntry.replayParts;
    nextEntry.runCount = 0;
    nextEntry.currentClipIndex = nextEntry.runCompletedClipIds.length;
  }
  if (slice.study) {
    nextEntry.reviewedClipIds = withoutIds(current.reviewedClipIds, drop);
    delete nextEntry.studyCompletedAt;
    nextEntry.studyRunCount = 0;
    const studyReplay = withoutReplayKeys(nextEntry.replayParts, (key) =>
      /^s\d/.test(key) || key.startsWith("gs:"),
    );
    if (studyReplay) nextEntry.replayParts = studyReplay;
    else delete nextEntry.replayParts;
  }
  const learn = { ...progress.learn };
  if (learnSliceIsEmpty(nextEntry)) delete learn[slice.key];
  else learn[slice.key] = nextEntry;
  return { ...progress, learn };
}

function eraseInterviewSlice(
  progress: StoredProgress,
  slice: AdminInterviewErase,
): StoredProgress {
  const interview = { ...progress.interview };
  if (slice.clipIds === null) {
    delete interview[slice.slug];
    return { ...progress, interview };
  }
  const current = interview[slice.slug];
  if (!current || slice.clipIds.length === 0) return progress;
  const drop = new Set(slice.clipIds);
  const completedClipIds = withoutIds(current.completedClipIds, drop);
  if (completedClipIds.length === 0) {
    delete interview[slice.slug];
    return { ...progress, interview };
  }
  interview[slice.slug] = {
    currentClipIndex: completedClipIds.length,
    completedClipIds,
  };
  return { ...progress, interview };
}

function videoMatchesClear(key: string, clear: AdminProgressClear): boolean {
  if (clear.videoKeys?.includes(key)) return true;
  return clear.videoPrefixes?.some((prefix) => key.startsWith(prefix)) ?? false;
}

function eraseVideos(progress: StoredProgress, clear: AdminProgressClear): StoredProgress {
  if (!clear.videoKeys?.length && !clear.videoPrefixes?.length) return progress;
  const videos: Record<string, LessonVideoProgress> = {};
  for (const [key, entry] of Object.entries(progress.videos)) {
    if (!videoMatchesClear(key, clear)) videos[key] = entry;
  }
  return { ...progress, videos };
}

function uniqueVisitKeys(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function grammarLessonDropped(lessonKey: string, clear: AdminProgressClear): boolean {
  if (!lessonKey.startsWith("grammar-world/")) return false;
  if (clear.grammarWorld) return true;
  const topicId = lessonKey.slice("grammar-world/".length);
  return clear.grammarTopics?.includes(topicId) ?? false;
}

function eraseGrammarWorld(progress: StoredProgress, clear: AdminProgressClear): StoredProgress {
  if (!progress.grammarWorld) return progress;
  if (clear.grammarWorld) {
    const next = { ...progress };
    delete next.grammarWorld;
    return next;
  }
  const topics = new Set(clear.grammarTopics ?? []);
  const areas = new Set(clear.grammarAreas ?? []);
  if (topics.size === 0 && areas.size === 0) return progress;
  const stages = { ...progress.grammarWorld.stages };
  for (const id of topics) delete stages[id];
  const summits = { ...progress.grammarWorld.summits };
  for (const id of areas) delete summits[id];
  if (Object.keys(stages).length === 0 && Object.keys(summits).length === 0) {
    const next = { ...progress };
    delete next.grammarWorld;
    return next;
  }
  return {
    ...progress,
    grammarWorld: {
      stages,
      ...(Object.keys(summits).length > 0 ? { summits } : {}),
    },
  };
}

function stripVisit(visit: Visit, clear: AdminProgressClear): Visit {
  const lessons = new Set(clear.visitLessons ?? []);
  const dropGrammar = (lessonKey: string) => grammarLessonDropped(lessonKey, clear);
  const clips = visit.clips.filter((clip) => {
    if (dropGrammar(clip.lessonKey)) return false;
    if (clear.visitStudy && lessons.has(clip.lessonKey)) return false;
    return true;
  });
  const videos = clear.visitVideo
    ? visit.videos.filter((video) => !videoMatchesClear(video.key, clear))
    : visit.videos;
  const exerciseLessons = (visit.exerciseLessons ?? []).filter((lesson) => {
    if (dropGrammar(lesson.lessonKey)) return false;
    if (clear.visitListening && lessons.has(lesson.lessonKey)) return false;
    return true;
  });
  const leftSessions = (visit.leftSessions ?? []).filter((session) => {
    if (dropGrammar(session.lessonKey)) return false;
    if (!lessons.has(session.lessonKey)) return true;
    if (session.kind === "study" && clear.visitStudy) return false;
    if (session.kind === "practice" && clear.visitListening) return false;
    return true;
  });
  const next: Visit = {
    ...visit,
    clips,
    videos,
    lessons: uniqueVisitKeys([
      ...clips.map((clip) => clip.lessonKey),
      ...exerciseLessons.map((lesson) => lesson.lessonKey),
      ...leftSessions.map((session) => session.lessonKey),
      ...videos
        .map((video) => lessonKeyFromVideo(video.key))
        .filter((key): key is string => Boolean(key)),
    ]),
    exercisesCompleted: exerciseLessons.reduce((sum, lesson) => sum + lesson.completed, 0),
    listeningRuns: exerciseLessons.reduce((sum, lesson) => sum + lesson.fullRuns, 0),
  };
  if (exerciseLessons.length > 0) next.exerciseLessons = exerciseLessons;
  else delete next.exerciseLessons;
  if (leftSessions.length > 0) next.leftSessions = leftSessions;
  else delete next.leftSessions;
  return next;
}

function eraseVisits(progress: StoredProgress, clear: AdminProgressClear): StoredProgress {
  if (!progress.visits?.length) return progress;
  const touchesGrammar = clear.grammarWorld === true || (clear.grammarTopics?.length ?? 0) > 0;
  if (!clear.visitStudy && !clear.visitListening && !clear.visitVideo && !touchesGrammar) return progress;
  return {
    ...progress,
    visits: progress.visits.map((visit) => stripVisit(visit, clear)),
  };
}

function applyAdminProgressClear(
  progress: StoredProgress,
  clear: AdminProgressClear,
): StoredProgress {
  if (clear.scope === "all") return structuredClone(DEFAULT_PROGRESS);
  let next = progress;
  for (const slice of clear.learn ?? []) next = eraseLearnSlice(next, slice);
  for (const slice of clear.interview ?? []) next = eraseInterviewSlice(next, slice);
  next = eraseVideos(next, clear);
  next = eraseGrammarWorld(next, clear);
  next = eraseVisits(next, clear);
  return next;
}

/** Apply one admin deletion and remember it so a later sync cannot restore it. */
export function commitAdminProgressClear(
  progress: StoredProgress,
  clear: AdminProgressClear,
): StoredProgress {
  const normalized = normalizeOneClear(clear);
  if (!normalized) return progress;
  const clears = unionAdminClears(
    (progress.adminClears ?? []).filter((entry) => entry.id !== normalized.id),
    [normalized],
  );
  const applied = applyAdminProgressClear(progress, normalized);
  const adminClearAck = (progress.adminClearAck ?? []).filter(
    (id) => id !== normalized.id && clears.some((entry) => entry.id === id),
  );
  return normalizeProgress({
    ...applied,
    adminClears: clears,
    ...(adminClearAck.length > 0 ? { adminClearAck } : {}),
  });
}

/**
 * Learner uploads keep whatever deletions the server already stored.
 * A device cannot invent a clear, and it cannot drop one.
 */
export function progressKeepingServerClears(
  incoming: StoredProgress,
  existing: StoredProgress,
): StoredProgress {
  if (!existing.adminClears?.length) {
    if (!incoming.adminClears?.length && !incoming.adminClearAck?.length) return incoming;
    const next: StoredProgress = { ...incoming };
    delete next.adminClears;
    delete next.adminClearAck;
    return next;
  }
  return { ...incoming, adminClears: existing.adminClears };
}

export function lessonVideoProgressKey(
  levelSlug: string,
  chapterSlug: string,
  videoId: string,
): string {
  return `${levelSlug}/${chapterSlug}/${videoId}`;
}

export function lessonVideoStatus(
  entry: LessonVideoProgress | undefined,
): LessonVideoStatus {
  if (entry?.watchedAt) return "watched";
  if ((entry?.positionSeconds ?? 0) >= 1) return "in-progress";
  return "not-started";
}

export function saveLessonVideoPosition(
  progress: StoredProgress,
  key: string,
  positionSeconds: number,
  options?: { now?: string; force?: boolean },
): StoredProgress {
  if (!key) return progress;
  const now = options?.now ?? new Date().toISOString();
  const seconds = Math.min(86_400, Math.max(0, positionSeconds));
  const current = progress.videos[key];
  if (
    !options?.force &&
    current &&
    Math.abs(current.positionSeconds - seconds) < 0.8
  ) {
    return progress;
  }

  return {
    ...progress,
    videos: {
      ...progress.videos,
      [key]: {
        positionSeconds: seconds,
        updatedAt: now,
        ...(current?.watchedAt ? { watchedAt: current.watchedAt } : {}),
      },
    },
  };
}

export function setLessonVideoWatched(
  progress: StoredProgress,
  key: string,
  watched: boolean,
  now = new Date().toISOString(),
): StoredProgress {
  if (!key) return progress;
  const current = progress.videos[key];
  const nextEntry: LessonVideoProgress = {
    positionSeconds: watched ? 0 : (current?.positionSeconds ?? 0),
    updatedAt: now,
  };
  if (watched) nextEntry.watchedAt = now;

  return {
    ...progress,
    videos: {
      ...progress.videos,
      [key]: nextEntry,
    },
  };
}

export function todayIsoDate(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** IANA zone, or undefined when `value` is missing or not a real timezone. */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 80) return undefined;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return undefined;
  }
}

function deviceTimeZone(): string | undefined {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return undefined;
  }
}

/**
 * Calendar day (`YYYY-MM-DD`) in `timeZone`, or on this device when omitted.
 * The streak uses this so the day changes at local midnight.
 */
export function localCalendarDay(now = new Date(), timeZone?: string): string {
  const zone = validTimeZone(timeZone);
  if (!zone) return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  if (!year || !month || !day) return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());
  return formatYmd(year, month, day);
}

function mergedStreakTimeZone(a: StoredProgress, b: StoredProgress): string | undefined {
  const zoneA = validTimeZone(a.streakTimeZone);
  const zoneB = validTimeZone(b.streakTimeZone);
  if (zoneA && zoneB) {
    return (b.lastPracticeDate ?? "") >= (a.lastPracticeDate ?? "") ? zoneB : zoneA;
  }
  return zoneB ?? zoneA;
}

function isoDay(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  return value.slice(0, 10);
}

/** Date-only values stay as written. Timestamps use `timeZone`, or UTC when unset. */
function practiceDayKey(value: string | undefined, timeZone: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  if (!timeZone || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return localCalendarDay(date, timeZone);
}

/** Minutes after local midnight, or null when `value` is not a timestamp. */
function localMinutesOfDay(value: string, timeZone: string | undefined): number | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const zone = validTimeZone(timeZone);
  if (!zone) return date.getHours() * 60 + date.getMinutes();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return (hour % 24) * 60 + minute;
}

const ACTIVITY_KEEP_DAYS = 120;

function countField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(1_000_000, Math.floor(value))
    : 0;
}

function activityCutoff(now = new Date()): string {
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - ACTIVITY_KEEP_DAYS);
  return todayIsoDate(cutoff);
}

type DayCounts = {
  studyRuns: number;
  practiceRuns: number;
  clips: number;
  exercises: number;
  videoSeconds: number;
  activeSeconds: number;
};

function readDay(entry: DayActivity | undefined): DayCounts {
  return {
    studyRuns: entry?.studyRuns ?? 0,
    practiceRuns: entry?.practiceRuns ?? 0,
    clips: entry?.clips ?? 0,
    exercises: entry?.exercises ?? 0,
    videoSeconds: entry?.videoSeconds ?? 0,
    activeSeconds: entry?.activeSeconds ?? 0,
  };
}

function packDay(counts: DayCounts): DayActivity | null {
  if (
    counts.studyRuns === 0 &&
    counts.practiceRuns === 0 &&
    counts.clips === 0 &&
    counts.exercises === 0 &&
    counts.videoSeconds === 0 &&
    counts.activeSeconds === 0
  ) {
    return null;
  }
  const day: DayActivity = {
    studyRuns: counts.studyRuns,
    practiceRuns: counts.practiceRuns,
  };
  if (counts.clips > 0) day.clips = counts.clips;
  if (counts.exercises > 0) day.exercises = counts.exercises;
  if (counts.videoSeconds > 0) day.videoSeconds = counts.videoSeconds;
  if (counts.activeSeconds > 0) day.activeSeconds = counts.activeSeconds;
  return day;
}

function normalizeActivity(
  value: unknown,
  now = new Date(),
): Record<string, DayActivity> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const cutoff = activityCutoff(now);
  const activity: Record<string, DayActivity> = {};
  for (const [day, entry] of Object.entries(value)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < cutoff) continue;
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const packed = packDay({
      studyRuns: countField(record.studyRuns),
      practiceRuns: countField(record.practiceRuns),
      clips: countField(record.clips),
      exercises: countField(record.exercises),
      videoSeconds: countField(record.videoSeconds),
      activeSeconds: countField(record.activeSeconds),
    });
    if (packed) activity[day] = packed;
  }
  return Object.keys(activity).length > 0 ? activity : undefined;
}

function mergeActivity(
  left: Record<string, DayActivity> | undefined,
  right: Record<string, DayActivity> | undefined,
): Record<string, DayActivity> | undefined {
  const days = new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})]);
  const merged: Record<string, DayActivity> = {};
  for (const day of days) {
    const a = readDay(left?.[day]);
    const b = readDay(right?.[day]);
    const packed = packDay({
      studyRuns: Math.max(a.studyRuns, b.studyRuns),
      practiceRuns: Math.max(a.practiceRuns, b.practiceRuns),
      clips: Math.max(a.clips, b.clips),
      exercises: Math.max(a.exercises, b.exercises),
      videoSeconds: Math.max(a.videoSeconds, b.videoSeconds),
      activeSeconds: Math.max(a.activeSeconds, b.activeSeconds),
    });
    if (packed) merged[day] = packed;
  }
  return normalizeActivity(merged);
}

function dateFromStamp(value: string): Date {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function recordDayRun(
  progress: StoredProgress,
  field: "studyRuns" | "practiceRuns",
  now: Date,
): StoredProgress {
  const day = todayIsoDate(now);
  const current = readDay(progress.activity?.[day]);
  current[field] += 1;
  const packed = packDay(current);
  return {
    ...progress,
    activity: {
      ...progress.activity,
      ...(packed ? { [day]: packed } : {}),
    },
  };
}

/** A return after this gap starts a new visit. Hidden time is not included. */
export const VISIT_IDLE_MS = 15 * 60 * 1000;
export const VISIT_KEEP_COUNT = 60;
export const VISIT_KEEP_DAYS = 90;
/** A currentTime jump larger than this is a seek, not watch time. */
export const VIDEO_PLAYED_JUMP_SECONDS = 2;

const VISIT_LIST_CAP = {
  lessons: 24,
  clips: 240,
  videos: 40,
  exerciseLessons: 24,
  leftSessions: 40,
  jumps: 24,
  onboarding: 8,
  pwaPrompts: 12,
};

export type VisitRange = "today" | "7d" | "30d" | "90d" | "all";

const VISIT_RANGE_DAYS: Record<Exclude<VisitRange, "all">, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

export type VisitSummary = {
  activeSeconds: number;
  visitCount: number;
  clipCount: number;
  exercisesCompleted: number;
  listeningRuns: number;
  videoSeconds: number;
  videosWatched: number;
};

function textId(value: unknown, max = 160): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function uniqueTexts(values: readonly string[], max: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= max) break;
  }
  return result;
}

function lessonKeyFromVideo(key: string): string | null {
  const parts = key.split("/");
  if (parts.length < 3 || !parts[0] || !parts[1]) return null;
  return `${parts[0]}/${parts[1]}`;
}

function roundSeconds(value: number): number {
  return Math.round(value);
}

function normalizeVisitClip(value: unknown): VisitClip | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lessonKey = textId(record.lessonKey);
  const clipId = textId(record.clipId);
  if (!lessonKey || !clipId) return null;
  return { lessonKey, clipId };
}

function normalizeVisitVideo(value: unknown): VisitVideo | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const key = textId(record.key);
  if (!key) return null;
  const seconds = positiveSeconds(record.seconds, 1_000_000);
  const leftAtSeconds = positiveSeconds(record.leftAtSeconds);
  const durationSeconds = positiveSeconds(record.durationSeconds);
  const video: VisitVideo = {
    key,
    title: textId(record.title, 200) || key,
    seconds,
    leftAtSeconds,
    watched: record.watched === true,
  };
  if (durationSeconds > 0) video.durationSeconds = durationSeconds;
  if (!video.watched && video.seconds === 0 && video.leftAtSeconds === 0) return null;
  return video;
}

function positiveSeconds(value: unknown, max = 86_400): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(max, value);
}

function normalizeVisitLeftSession(value: unknown): VisitLeftSession | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lessonKey = textId(record.lessonKey);
  const kind = record.kind === "study" || record.kind === "practice" ? record.kind : null;
  if (!lessonKey || !kind) return null;
  const partNumber = countField(record.partNumber);
  const partCount = countField(record.partCount);
  const clipCount = countField(record.clipCount);
  if (partNumber < 1 || partCount < 1 || clipCount < 1) return null;
  const startedAt = stampIso(record.startedAt, "");
  if (!startedAt) return null;
  const stoppedAt = stampIso(record.stoppedAt, startedAt);
  const clipsDone = Math.min(
    clipCount,
    typeof record.clipsDone === "number" && Number.isFinite(record.clipsDone) && record.clipsDone > 0
      ? Math.floor(record.clipsDone)
      : 0,
  );
  return {
    lessonKey,
    kind,
    partNumber: Math.min(partNumber, partCount),
    partCount,
    clipsDone,
    clipCount,
    startedAt,
    stoppedAt: stoppedAt < startedAt ? startedAt : stoppedAt,
  };
}

function exerciseLessonHasWork(lesson: VisitExerciseLesson): boolean {
  return lesson.completed > 0 || lesson.fullRuns > 0 || (lesson.parts ?? 0) > 0;
}

function normalizeVisitJump(value: unknown): VisitJump | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lessonKey = textId(record.lessonKey);
  if (!lessonKey || typeof record.passed !== "boolean") return null;
  return { lessonKey, passed: record.passed };
}

function onboardingKey(entry: VisitOnboarding): string {
  return `${entry.outcome}\n${(entry.reasons ?? []).join("\n")}`;
}

function normalizeVisitOnboarding(value: unknown): VisitOnboarding | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const at = stampIso(record.at, "");
  if (!at) return null;
  if (record.outcome === "completed") return { at, outcome: "completed" };
  if (record.outcome !== "skipped") return null;
  const reasons = Array.isArray(record.reasons)
    ? uniqueTexts(
        record.reasons
          .filter((reason): reason is string => typeof reason === "string")
          .map((reason) => reason.trim().slice(0, 120))
          .filter(Boolean),
        8,
      )
    : [];
  return { at, outcome: "skipped", ...(reasons.length > 0 ? { reasons } : {}) };
}

/** One entry per outcome and reason set; the first time it happened wins. */
function mergeOnboarding(
  left: readonly VisitOnboarding[] | undefined,
  right: readonly VisitOnboarding[] | undefined,
): VisitOnboarding[] {
  const byKey = new Map<string, VisitOnboarding>();
  for (const entry of [...(left ?? []), ...(right ?? [])]) {
    const key = onboardingKey(entry);
    const existing = byKey.get(key);
    if (!existing || entry.at < existing.at) byKey.set(key, { ...entry });
  }
  return [...byKey.values()]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .slice(0, VISIT_LIST_CAP.onboarding);
}

function normalizeExerciseLesson(value: unknown): VisitExerciseLesson | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const lessonKey = textId(record.lessonKey);
  if (!lessonKey) return null;
  const completed = countField(record.completed);
  const fullRuns = countField(record.fullRuns);
  const parts = countField(record.parts);
  if (completed === 0 && fullRuns === 0 && parts === 0) return null;
  return { lessonKey, completed, fullRuns, ...(parts > 0 ? { parts } : {}) };
}

function stampIso(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return fallback;
  return new Date(time).toISOString();
}

function leftSessionKey(session: VisitLeftSession): string {
  return `${session.lessonKey}\n${session.kind}\n${session.partNumber}\n${session.startedAt}`;
}

/** Study, practice, a jump test, a watched video, or a click. Sitting on an open page is none of these. */
function visitHasStudy(visit: Visit): boolean {
  if (visit.clips.length > 0 || visit.exercisesCompleted > 0 || visit.listeningRuns > 0) {
    return true;
  }
  if ((visit.jumps ?? []).length > 0) return true;
  if ((visit.leftSessions ?? []).length > 0 || (visit.wrongAttempts ?? 0) > 0) return true;
  if ((visit.exerciseLessons ?? []).some((lesson) => exerciseLessonHasWork(lesson))) {
    return true;
  }
  const played = visit.videos.reduce((sum, video) => sum + video.seconds, 0);
  return played >= 1 || visit.videos.some((video) => video.watched);
}

function withoutIdleActiveTime(visit: Visit): Visit {
  if (visitHasStudy(visit) || visit.activeSeconds === 0) return visit;
  return { ...visit, activeSeconds: 0 };
}

function withVisitTotals(visit: Visit): Visit {
  const exerciseLessons = visit.exerciseLessons ?? [];
  const leftSessions = visit.leftSessions ?? [];
  const jumps = visit.jumps ?? [];
  const fromLessons = exerciseLessons.reduce((sum, lesson) => sum + lesson.completed, 0);
  const fromRuns = exerciseLessons.reduce((sum, lesson) => sum + lesson.fullRuns, 0);
  const lessonKeys = uniqueTexts(
    [
      ...visit.lessons,
      ...visit.clips.map((clip) => clip.lessonKey),
      ...exerciseLessons.map((lesson) => lesson.lessonKey),
      ...leftSessions.map((session) => session.lessonKey),
      ...jumps.map((jump) => jump.lessonKey),
      ...visit.videos
        .map((video) => lessonKeyFromVideo(video.key))
        .filter((key): key is string => Boolean(key)),
    ],
    VISIT_LIST_CAP.lessons,
  );
  const next: Visit = {
    ...visit,
    lessons: lessonKeys,
    exercisesCompleted: Math.max(visit.exercisesCompleted, fromLessons),
    listeningRuns: Math.max(visit.listeningRuns, fromRuns),
  };
  if (exerciseLessons.length > 0) next.exerciseLessons = exerciseLessons;
  else delete next.exerciseLessons;
  if (leftSessions.length > 0) next.leftSessions = leftSessions;
  else delete next.leftSessions;
  if (jumps.length > 0) next.jumps = jumps;
  else delete next.jumps;
  if (!next.onboarding?.length) delete next.onboarding;
  if (!next.wrongAttempts) delete next.wrongAttempts;
  if (!next.pwaPrompts?.length) delete next.pwaPrompts;
  return withoutIdleActiveTime(next);
}

function normalizeVisit(value: unknown): Visit | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = textId(record.id, 80);
  if (!id) return null;
  const startedAt = stampIso(record.startedAt, "");
  if (!startedAt) return null;
  const endedAt = stampIso(record.endedAt, startedAt);
  const clips: VisitClip[] = [];
  const seenClips = new Set<string>();
  if (Array.isArray(record.clips)) {
    for (const entry of record.clips) {
      const clip = normalizeVisitClip(entry);
      if (!clip) continue;
      const key = `${clip.lessonKey}/${clip.clipId}`;
      if (seenClips.has(key)) continue;
      seenClips.add(key);
      clips.push(clip);
      if (clips.length >= VISIT_LIST_CAP.clips) break;
    }
  }
  const videos: VisitVideo[] = [];
  const seenVideos = new Set<string>();
  if (Array.isArray(record.videos)) {
    for (const entry of record.videos) {
      const video = normalizeVisitVideo(entry);
      if (!video || seenVideos.has(video.key)) continue;
      seenVideos.add(video.key);
      videos.push(video);
      if (videos.length >= VISIT_LIST_CAP.videos) break;
    }
  }
  const exerciseLessons: VisitExerciseLesson[] = [];
  const seenLessons = new Set<string>();
  if (Array.isArray(record.exerciseLessons)) {
    for (const entry of record.exerciseLessons) {
      const lesson = normalizeExerciseLesson(entry);
      if (!lesson || seenLessons.has(lesson.lessonKey)) continue;
      seenLessons.add(lesson.lessonKey);
      exerciseLessons.push(lesson);
      if (exerciseLessons.length >= VISIT_LIST_CAP.exerciseLessons) break;
    }
  }
  const leftSessions: VisitLeftSession[] = [];
  const seenLeft = new Set<string>();
  if (Array.isArray(record.leftSessions)) {
    for (const entry of record.leftSessions) {
      const session = normalizeVisitLeftSession(entry);
      if (!session) continue;
      const key = leftSessionKey(session);
      if (seenLeft.has(key)) continue;
      seenLeft.add(key);
      leftSessions.push(session);
      if (leftSessions.length >= VISIT_LIST_CAP.leftSessions) break;
    }
  }
  const jumps: VisitJump[] = [];
  const seenJumps = new Set<string>();
  if (Array.isArray(record.jumps)) {
    for (const entry of record.jumps) {
      const jump = normalizeVisitJump(entry);
      if (!jump || seenJumps.has(jump.lessonKey)) continue;
      seenJumps.add(jump.lessonKey);
      jumps.push(jump);
      if (jumps.length >= VISIT_LIST_CAP.jumps) break;
    }
  }
  const onboarding = mergeOnboarding(
    Array.isArray(record.onboarding)
      ? record.onboarding
          .map(normalizeVisitOnboarding)
          .filter((entry): entry is VisitOnboarding => entry !== null)
      : [],
    [],
  );
  const wrongAttempts = countField(record.wrongAttempts);
  const client = normalizeVisitClient(record.client);
  const pwaPrompts = normalizePwaPrompts(record.pwaPrompts);
  return withVisitTotals({
    id,
    startedAt,
    endedAt: endedAt < startedAt ? startedAt : endedAt,
    activeSeconds: roundSeconds(positiveSeconds(record.activeSeconds, 1_000_000)),
    lessons: Array.isArray(record.lessons)
      ? uniqueTexts(
          record.lessons.filter((item): item is string => typeof item === "string"),
          VISIT_LIST_CAP.lessons,
        )
      : [],
    clips,
    exercisesCompleted: countField(record.exercisesCompleted),
    listeningRuns: countField(record.listeningRuns),
    videos,
    ...(exerciseLessons.length > 0 ? { exerciseLessons } : {}),
    ...(leftSessions.length > 0 ? { leftSessions } : {}),
    ...(jumps.length > 0 ? { jumps } : {}),
    ...(onboarding.length > 0 ? { onboarding } : {}),
    ...(wrongAttempts > 0 ? { wrongAttempts } : {}),
    ...(client ? { client } : {}),
    ...(pwaPrompts.length > 0 ? { pwaPrompts } : {}),
  });
}

function normalizeVisits(value: unknown): Visit[] {
  if (!Array.isArray(value)) return [];
  const visits: Visit[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const visit = normalizeVisit(entry);
    if (!visit || seen.has(visit.id)) continue;
    seen.add(visit.id);
    visits.push(visit);
  }
  return visits;
}

function mergeExerciseLessons(
  left: readonly VisitExerciseLesson[] | undefined,
  right: readonly VisitExerciseLesson[] | undefined,
): VisitExerciseLesson[] {
  const byKey = new Map<string, VisitExerciseLesson>();
  for (const lesson of [...(left ?? []), ...(right ?? [])]) {
    const existing = byKey.get(lesson.lessonKey);
    if (!existing) {
      byKey.set(lesson.lessonKey, { ...lesson });
      continue;
    }
    existing.completed = Math.max(existing.completed, lesson.completed);
    existing.fullRuns = Math.max(existing.fullRuns, lesson.fullRuns);
    const parts = Math.max(existing.parts ?? 0, lesson.parts ?? 0);
    if (parts > 0) existing.parts = parts;
  }
  return [...byKey.values()].slice(0, VISIT_LIST_CAP.exerciseLessons);
}

function mergeJumps(
  left: readonly VisitJump[] | undefined,
  right: readonly VisitJump[] | undefined,
): VisitJump[] {
  const byKey = new Map<string, VisitJump>();
  for (const jump of [...(left ?? []), ...(right ?? [])]) {
    const existing = byKey.get(jump.lessonKey);
    if (!existing) {
      byKey.set(jump.lessonKey, { ...jump });
      continue;
    }
    if (jump.passed) existing.passed = true;
  }
  return [...byKey.values()].slice(0, VISIT_LIST_CAP.jumps);
}

function mergeLeftSessions(
  left: readonly VisitLeftSession[] | undefined,
  right: readonly VisitLeftSession[] | undefined,
): VisitLeftSession[] {
  const byKey = new Map<string, VisitLeftSession>();
  for (const session of [...(left ?? []), ...(right ?? [])]) {
    const key = leftSessionKey(session);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...session });
      continue;
    }
    existing.clipsDone = Math.max(existing.clipsDone, session.clipsDone);
    existing.clipCount = Math.max(existing.clipCount, session.clipCount);
    existing.partCount = Math.max(existing.partCount, session.partCount);
    if (session.stoppedAt > existing.stoppedAt) existing.stoppedAt = session.stoppedAt;
  }
  return [...byKey.values()].slice(0, VISIT_LIST_CAP.leftSessions);
}

function mergeVisitVideos(
  left: readonly VisitVideo[],
  right: readonly VisitVideo[],
  newerIsLeft: boolean,
): VisitVideo[] {
  const byKey = new Map<string, VisitVideo>();
  const primary = newerIsLeft ? left : right;
  const secondary = newerIsLeft ? right : left;
  for (const video of secondary) byKey.set(video.key, { ...video });
  for (const video of primary) {
    const other = byKey.get(video.key);
    if (!other) {
      byKey.set(video.key, { ...video });
      continue;
    }
    const duration = Math.max(video.durationSeconds ?? 0, other.durationSeconds ?? 0);
    const merged: VisitVideo = {
      key: video.key,
      title: video.title || other.title,
      seconds: Math.max(video.seconds, other.seconds),
      leftAtSeconds: video.leftAtSeconds,
      watched: video.watched || other.watched,
    };
    if (duration > 0) merged.durationSeconds = duration;
    byKey.set(video.key, merged);
  }
  return [...byKey.values()].slice(0, VISIT_LIST_CAP.videos);
}

function mergeVisit(left: Visit, right: Visit): Visit {
  const newerIsLeft = left.endedAt >= right.endedAt;
  const clips: VisitClip[] = [];
  const seen = new Set<string>();
  for (const clip of [...left.clips, ...right.clips]) {
    const key = `${clip.lessonKey}/${clip.clipId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clips.push(clip);
    if (clips.length >= VISIT_LIST_CAP.clips) break;
  }
  const wrongAttempts = Math.max(left.wrongAttempts ?? 0, right.wrongAttempts ?? 0);
  return withVisitTotals({
    id: left.id,
    startedAt: left.startedAt <= right.startedAt ? left.startedAt : right.startedAt,
    endedAt: newerIsLeft ? left.endedAt : right.endedAt,
    activeSeconds: Math.max(left.activeSeconds, right.activeSeconds),
    lessons: uniqueTexts([...left.lessons, ...right.lessons], VISIT_LIST_CAP.lessons),
    clips,
    exercisesCompleted: Math.max(left.exercisesCompleted, right.exercisesCompleted),
    listeningRuns: Math.max(left.listeningRuns, right.listeningRuns),
    videos: mergeVisitVideos(left.videos, right.videos, newerIsLeft),
    exerciseLessons: mergeExerciseLessons(left.exerciseLessons, right.exerciseLessons),
    leftSessions: mergeLeftSessions(left.leftSessions, right.leftSessions),
    jumps: mergeJumps(left.jumps, right.jumps),
    onboarding: mergeOnboarding(left.onboarding, right.onboarding),
    ...(wrongAttempts > 0 ? { wrongAttempts } : {}),
    ...mergeVisitClient(left, right),
    ...mergePwaPrompts(left.pwaPrompts, right.pwaPrompts),
  });
}

function mergeVisits(left: readonly Visit[] | undefined, right: readonly Visit[] | undefined): Visit[] {
  const byId = new Map<string, Visit>();
  for (const visit of left ?? []) byId.set(visit.id, visit);
  for (const visit of right ?? []) {
    const existing = byId.get(visit.id);
    byId.set(visit.id, existing ? mergeVisit(existing, visit) : visit);
  }
  return [...byId.values()];
}

function visitDay(visit: Visit): string | null {
  return isoDay(visit.startedAt);
}

function raiseActivityFromVisits(
  activity: Record<string, DayActivity> | undefined,
  visits: readonly Visit[],
  now: Date,
): Record<string, DayActivity> | undefined {
  const buckets = new Map<
    string,
    { clips: Set<string>; exercises: number; videoSeconds: number; activeSeconds: number }
  >();
  for (const visit of visits) {
    const day = visitDay(visit);
    if (!day) continue;
    const bucket = buckets.get(day) ?? {
      clips: new Set<string>(),
      exercises: 0,
      videoSeconds: 0,
      activeSeconds: 0,
    };
    for (const clip of visit.clips) bucket.clips.add(`${clip.lessonKey}/${clip.clipId}`);
    bucket.exercises += visit.exercisesCompleted;
    bucket.videoSeconds += visit.videos.reduce((sum, video) => sum + video.seconds, 0);
    bucket.activeSeconds += visit.activeSeconds;
    buckets.set(day, bucket);
  }

  const next: Record<string, DayActivity> = { ...(activity ?? {}) };
  for (const [day, bucket] of buckets) {
    const current = readDay(next[day]);
    const packed = packDay({
      studyRuns: current.studyRuns,
      practiceRuns: current.practiceRuns,
      clips: Math.max(current.clips, bucket.clips.size),
      exercises: Math.max(current.exercises, bucket.exercises),
      videoSeconds: Math.max(current.videoSeconds, roundSeconds(bucket.videoSeconds)),
      // Visits still on the document are the whole story for this day.
      // An open page with no study must not keep earlier idle seconds.
      activeSeconds: roundSeconds(bucket.activeSeconds),
    });
    if (packed) next[day] = packed;
    else delete next[day];
  }
  return normalizeActivity(next, now);
}

function retainVisits(visits: readonly Visit[], now: Date): Visit[] {
  const cutoff = now.getTime() - VISIT_KEEP_DAYS * 86_400_000;
  const fresh = visits.filter((visit) => {
    const started = Date.parse(visit.startedAt);
    return !Number.isNaN(started) && started >= cutoff;
  });
  fresh.sort((left, right) => (left.startedAt < right.startedAt ? 1 : left.startedAt > right.startedAt ? -1 : 0));
  return fresh.slice(0, VISIT_KEEP_COUNT);
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function applyVisitRetention(progress: StoredProgress, now: Date): StoredProgress {
  const all = progress.visits ?? [];
  const activity = raiseActivityFromVisits(progress.activity, all, now);
  const kept = retainVisits(all, now);
  const next: StoredProgress = {
    ...progress,
    ...(activity ? { activity } : {}),
  };
  if (!activity) delete next.activity;
  if (kept.length > 0) next.visits = kept;
  else delete next.visits;
  if (sameJson(progress.visits, next.visits) && sameJson(progress.activity, next.activity)) {
    return progress;
  }
  return next;
}

function replaceVisit(visits: readonly Visit[], visit: Visit): Visit[] {
  const index = visits.findIndex((entry) => entry.id === visit.id);
  if (index < 0) return [...visits, visit];
  const next = visits.slice();
  next[index] = visit;
  return next;
}

export function createVisitId(now = new Date()): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") return cryptoObj.randomUUID();
  return `v-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function blankVisit(id: string, now: Date): Visit {
  const stamp = now.toISOString();
  return {
    id,
    startedAt: stamp,
    endedAt: stamp,
    activeSeconds: 0,
    lessons: [],
    clips: [],
    exercisesCompleted: 0,
    listeningRuns: 0,
    videos: [],
  };
}

const PWA_PROMPT_KINDS = new Set<VisitPwaPromptKind>(["install", "installed", "cancelled", "later"]);

/** How many install-prompt moments the student header lists. */
export const PWA_PROMPT_LIST_CAP = 8;

/**
 * Phone or desktop for a visit. Tablets count as phones. Null when the
 * browser gave us nothing to classify.
 */
export function visitClientFromDevice(
  device: SignInDevice | null,
  standalone: boolean,
): VisitClient | null {
  if (!device) return null;
  return {
    device: device === "desktop" ? "desktop" : "phone",
    surface: standalone ? "pwa" : "browser",
  };
}

export function describeVisitClient(client: VisitClient): string {
  const device = client.device === "phone" ? "Phone" : "Desktop";
  const surface = client.surface === "pwa" ? "App" : "Browser";
  return `${device} · ${surface}`;
}

export function describePwaPrompt(kind: VisitPwaPromptKind): string {
  if (kind === "install") return "Tapped Cài đặt";
  if (kind === "installed") return "Accepted the install";
  if (kind === "cancelled") return "Cancelled the install";
  return "Tapped Để sau";
}

/** Install-prompt moments across retained visits, newest first. */
export function recentPwaPrompts(
  progress: StoredProgress,
  limit = PWA_PROMPT_LIST_CAP,
): VisitPwaPrompt[] {
  const prompts = (progress.visits ?? []).flatMap((visit) => visit.pwaPrompts ?? []);
  return prompts.sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0)).slice(0, limit);
}

function earlierIso(left: string | undefined, right: string | undefined): string | undefined {
  if (!left) return right;
  if (!right) return left;
  return left <= right ? left : right;
}

function readPwaInstalledAt(value: unknown): string | undefined {
  const stamp = stampIso(value, "");
  return stamp || undefined;
}

function installedAtFromVisits(visits: readonly Visit[]): string | undefined {
  let earliest: string | undefined;
  for (const visit of visits) {
    if (visit.client?.surface === "pwa") earliest = earlierIso(earliest, visit.startedAt);
    for (const prompt of visit.pwaPrompts ?? []) {
      if (prompt.kind === "installed") earliest = earlierIso(earliest, prompt.at);
    }
  }
  return earliest;
}

function withPwaInstalled(progress: StoredProgress, at: string): StoredProgress {
  const next = earlierIso(progress.pwaInstalledAt, at);
  if (!next || next === progress.pwaInstalledAt) return progress;
  return { ...progress, pwaInstalledAt: next };
}

/** Remember that Chrome reported an accepted install, without a prompt-tap row. */
export function markPwaInstalled(progress: StoredProgress, now: Date): StoredProgress {
  return withPwaInstalled(progress, now.toISOString());
}

function withVisitClient(visit: Visit, client: VisitClient | null | undefined): Visit {
  if (visit.client || !client) return visit;
  return { ...visit, client };
}

function normalizeVisitClient(value: unknown): VisitClient | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const device = record.device === "phone" || record.device === "desktop" ? record.device : null;
  const surface = record.surface === "pwa" || record.surface === "browser" ? record.surface : null;
  if (!device || !surface) return undefined;
  return { device, surface };
}

function normalizePwaPrompt(value: unknown): VisitPwaPrompt | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string" || !PWA_PROMPT_KINDS.has(kind as VisitPwaPromptKind)) return null;
  const at = stampIso(record.at, "");
  if (!at) return null;
  return { at, kind: kind as VisitPwaPromptKind };
}

function normalizePwaPrompts(value: unknown): VisitPwaPrompt[] {
  if (!Array.isArray(value)) return [];
  const prompts: VisitPwaPrompt[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const prompt = normalizePwaPrompt(entry);
    if (!prompt) continue;
    const key = `${prompt.at}\n${prompt.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    prompts.push(prompt);
    if (prompts.length >= VISIT_LIST_CAP.pwaPrompts) break;
  }
  prompts.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  return prompts;
}

function mergeVisitClient(left: Visit, right: Visit): { client?: VisitClient } {
  const earlier = left.startedAt <= right.startedAt ? left : right;
  const later = earlier === left ? right : left;
  const client = earlier.client ?? later.client;
  return client ? { client } : {};
}

function mergePwaPrompts(
  left: readonly VisitPwaPrompt[] | undefined,
  right: readonly VisitPwaPrompt[] | undefined,
): { pwaPrompts?: VisitPwaPrompt[] } {
  const prompts = normalizePwaPrompts([...(left ?? []), ...(right ?? [])]);
  return prompts.length > 0 ? { pwaPrompts: prompts } : {};
}

/** Append one install-prompt moment to the open visit. An accepted install also sticks. */
export function recordVisitPwaPrompt(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  kind: VisitPwaPromptKind,
  client?: VisitClient | null,
): { progress: StoredProgress; visitId: string } {
  const opened = openVisit(progress, now, preferredId, client);
  const prompts = normalizePwaPrompts([
    ...(opened.visit.pwaPrompts ?? []),
    { at: now.toISOString(), kind },
  ]);
  let next = commitVisit(opened.progress, { ...opened.visit, pwaPrompts: prompts }, now);
  if (kind === "installed") next = withPwaInstalled(next, now.toISOString());
  return { progress: next, visitId: opened.visitId };
}

/**
 * Continue `preferredId` when its last activity is within 15 minutes.
 * Otherwise start a new visit. Visible seconds are added only when continuing;
 * the idle gap itself is not watch time. `client` is how this launch was opened.
 * A visit keeps the client it started with.
 */
export function touchVisit(
  progress: StoredProgress,
  now: Date,
  options: { preferredId?: string | null; visibleSeconds?: number; client?: VisitClient | null },
): { progress: StoredProgress; visitId: string } {
  const preferredId = options.preferredId || null;
  const visibleSeconds = Math.max(0, options.visibleSeconds ?? 0);
  const existing = preferredId
    ? progress.visits?.find((visit) => visit.id === preferredId)
    : undefined;
  const endedMs = existing ? Date.parse(existing.endedAt) : Number.NaN;
  const gapMs = existing && !Number.isNaN(endedMs) ? now.getTime() - endedMs : Number.POSITIVE_INFINITY;

  if (!existing || gapMs > VISIT_IDLE_MS) {
    const visitId = !existing && preferredId ? preferredId : createVisitId(now);
    const created = withVisitClient(blankVisit(visitId, now), options.client);
    let next: StoredProgress = { ...progress, visits: [...(progress.visits ?? []), created] };
    if (created.client?.surface === "pwa") next = withPwaInstalled(next, created.startedAt);
    return { progress: applyVisitRetention(next, now), visitId };
  }

  const stamped = withVisitClient(existing, options.client);
  const base =
    stamped.client?.surface === "pwa" ? withPwaInstalled(progress, stamped.startedAt) : progress;
  const engaged = visitHasStudy(stamped);
  const add = engaged ? roundSeconds(Math.min(visibleSeconds, Math.max(0, gapMs / 1000))) : 0;
  const endedAt = now.toISOString();
  const clientChanged = stamped !== existing || base !== progress;

  if (!engaged) {
    if (!clientChanged && stamped.activeSeconds === 0 && stamped.endedAt === endedAt) {
      return { progress, visitId: stamped.id };
    }
    const updated: Visit = { ...stamped, endedAt, activeSeconds: 0 };
    return {
      visitId: stamped.id,
      progress: applyVisitRetention(
        { ...base, visits: replaceVisit(base.visits ?? [], updated) },
        now,
      ),
    };
  }
  if (add <= 0) {
    if (!clientChanged) return { progress, visitId: stamped.id };
    return {
      visitId: stamped.id,
      progress: applyVisitRetention(
        { ...base, visits: replaceVisit(base.visits ?? [], stamped) },
        now,
      ),
    };
  }

  const updated: Visit = {
    ...stamped,
    endedAt,
    activeSeconds: stamped.activeSeconds + add,
  };
  return {
    visitId: stamped.id,
    progress: applyVisitRetention(
      { ...base, visits: replaceVisit(base.visits ?? [], updated) },
      now,
    ),
  };
}

function openVisit(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  client?: VisitClient | null,
): { progress: StoredProgress; visitId: string; visit: Visit } {
  const opened = touchVisit(progress, now, { preferredId, visibleSeconds: 0, client });
  const visit = opened.progress.visits?.find((entry) => entry.id === opened.visitId);
  if (visit) return { ...opened, visit };
  const created = withVisitClient(blankVisit(opened.visitId, now), client);
  let next: StoredProgress = { ...opened.progress, visits: [...(opened.progress.visits ?? []), created] };
  if (created.client?.surface === "pwa") next = withPwaInstalled(next, created.startedAt);
  return {
    visitId: opened.visitId,
    visit: created,
    progress: applyVisitRetention(next, now),
  };
}

function commitVisit(
  progress: StoredProgress,
  visit: Visit,
  now: Date,
): StoredProgress {
  return applyVisitRetention(
    { ...progress, visits: replaceVisit(progress.visits ?? [], withVisitTotals(visit)) },
    now,
  );
}

export function recordVisitClip(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  lessonKey: string,
  clipId: string,
): { progress: StoredProgress; visitId: string } {
  const key = textId(lessonKey);
  const id = textId(clipId);
  if (!key || !id) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  if (opened.visit.clips.some((clip) => clip.lessonKey === key && clip.clipId === id)) {
    return { progress: opened.progress, visitId: opened.visitId };
  }
  const clips = [...opened.visit.clips, { lessonKey: key, clipId: id }].slice(0, VISIT_LIST_CAP.clips);
  return {
    visitId: opened.visitId,
    progress: commitVisit(opened.progress, { ...opened.visit, clips, lessons: [...opened.visit.lessons, key] }, now),
  };
}

function bumpExerciseLesson(
  visit: Visit,
  lessonKey: string,
  update: (lesson: VisitExerciseLesson) => void,
): Visit {
  const lessons = (visit.exerciseLessons ?? []).slice();
  const index = lessons.findIndex((lesson) => lesson.lessonKey === lessonKey);
  const current: VisitExerciseLesson = lessons[index]
    ? { ...lessons[index] }
    : { lessonKey, completed: 0, fullRuns: 0 };
  update(current);
  if (index >= 0) lessons[index] = current;
  else lessons.push(current);
  return {
    ...visit,
    exerciseLessons: lessons.slice(0, VISIT_LIST_CAP.exerciseLessons),
    lessons: [...visit.lessons, lessonKey],
  };
}

export function recordVisitExercise(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  lessonKey: string,
  count = 1,
  parts = 0,
): { progress: StoredProgress; visitId: string } {
  const key = textId(lessonKey);
  const amount = countField(count);
  const partAmount = countField(parts);
  if (!key || (amount === 0 && partAmount === 0)) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  const visit = bumpExerciseLesson(opened.visit, key, (lesson) => {
    lesson.completed += amount;
    if (partAmount > 0) lesson.parts = (lesson.parts ?? 0) + partAmount;
  });
  return { visitId: opened.visitId, progress: commitVisit(opened.progress, visit, now) };
}

/** Remember a finished jump test. One Lektion is stored once; a pass replaces a miss. */
export function recordVisitJump(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  lessonKey: string,
  passed: boolean,
): { progress: StoredProgress; visitId: string } {
  const key = textId(lessonKey);
  if (!key) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  const jumps = (opened.visit.jumps ?? []).slice();
  const index = jumps.findIndex((jump) => jump.lessonKey === key);
  if (index >= 0) {
    const current = jumps[index];
    if (!current || current.passed || !passed) {
      return { progress: opened.progress, visitId: opened.visitId };
    }
    jumps[index] = { lessonKey: key, passed: true };
  } else {
    jumps.push({ lessonKey: key, passed });
  }
  return {
    visitId: opened.visitId,
    progress: commitVisit(
      opened.progress,
      {
        ...opened.visit,
        jumps: jumps.slice(0, VISIT_LIST_CAP.jumps),
        lessons: [...opened.visit.lessons, key],
      },
      now,
    ),
  };
}

/**
 * Log the onboarding outcome on the current visit. The same outcome with the
 * same reasons is stored once per visit, so a retried skip does not repeat.
 */
export function recordVisitOnboarding(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  outcome: VisitOnboarding["outcome"],
  reasons: readonly string[] = [],
): { progress: StoredProgress; visitId: string } {
  const entry = normalizeVisitOnboarding({ at: now.toISOString(), outcome, reasons });
  if (!entry) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  const existing = opened.visit.onboarding ?? [];
  if (existing.some((logged) => onboardingKey(logged) === onboardingKey(entry))) {
    return { progress: opened.progress, visitId: opened.visitId };
  }
  return {
    visitId: opened.visitId,
    progress: commitVisit(
      opened.progress,
      { ...opened.visit, onboarding: mergeOnboarding(existing, [entry]) },
      now,
    ),
  };
}

export function recordVisitListeningRun(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  lessonKey: string,
): { progress: StoredProgress; visitId: string } {
  const key = textId(lessonKey);
  if (!key) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  const visit = bumpExerciseLesson(opened.visit, key, (lesson) => {
    lesson.fullRuns += 1;
  });
  return { visitId: opened.visitId, progress: commitVisit(opened.progress, visit, now) };
}

/** Remember a study or practice part that was opened and left unfinished. */
export function recordVisitLeftSession(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  session: {
    lessonKey: string;
    kind: "study" | "practice";
    partNumber: number;
    partCount: number;
    clipsDone: number;
    clipCount: number;
    startedAt: string;
  },
): { progress: StoredProgress; visitId: string } {
  const normalized = normalizeVisitLeftSession({ ...session, stoppedAt: now.toISOString() });
  if (!normalized) return { progress, visitId: preferredId || "" };
  const opened = openVisit(progress, now, preferredId);
  const existing = opened.visit.leftSessions ?? [];
  const key = leftSessionKey(normalized);
  const index = existing.findIndex((item) => leftSessionKey(item) === key);
  let leftSessions: VisitLeftSession[];
  if (index >= 0) {
    const prior = existing[index];
    if (!prior) return { progress: opened.progress, visitId: opened.visitId };
    if (prior.clipsDone >= normalized.clipsDone && prior.stoppedAt >= normalized.stoppedAt) {
      return { progress: opened.progress, visitId: opened.visitId };
    }
    leftSessions = existing.slice();
    leftSessions[index] = {
      ...prior,
      clipsDone: Math.max(prior.clipsDone, normalized.clipsDone),
      clipCount: Math.max(prior.clipCount, normalized.clipCount),
      partCount: Math.max(prior.partCount, normalized.partCount),
      stoppedAt: normalized.stoppedAt,
    };
  } else {
    leftSessions = [...existing, normalized].slice(-VISIT_LIST_CAP.leftSessions);
  }
  return {
    visitId: opened.visitId,
    progress: commitVisit(
      opened.progress,
      {
        ...opened.visit,
        leftSessions,
        lessons: [...opened.visit.lessons, normalized.lessonKey],
      },
      now,
    ),
  };
}

export function recordVisitWrongAttempt(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
): { progress: StoredProgress; visitId: string } {
  const opened = openVisit(progress, now, preferredId);
  const visit: Visit = {
    ...opened.visit,
    wrongAttempts: (opened.visit.wrongAttempts ?? 0) + 1,
  };
  return { visitId: opened.visitId, progress: commitVisit(opened.progress, visit, now) };
}

export function recordVisitVideo(
  progress: StoredProgress,
  now: Date,
  preferredId: string | null,
  update: {
    key: string;
    title?: string;
    addSeconds?: number;
    leftAtSeconds?: number;
    durationSeconds?: number;
    watched?: boolean;
  },
): { progress: StoredProgress; visitId: string } {
  const key = textId(update.key);
  if (!key) return { progress, visitId: preferredId || "" };
  const addSeconds = positiveSeconds(update.addSeconds, 1_000_000);
  const watched = update.watched === true;
  const opened = openVisit(progress, now, preferredId);
  const videos = opened.visit.videos.slice();
  const index = videos.findIndex((video) => video.key === key);
  const current = index >= 0 ? videos[index] : undefined;
  if (!current && addSeconds <= 0 && !watched) {
    return { progress: opened.progress, visitId: opened.visitId };
  }
  const duration = Math.max(current?.durationSeconds ?? 0, positiveSeconds(update.durationSeconds));
  const nextVideo: VisitVideo = {
    key,
    title: textId(update.title, 200) || current?.title || key,
    seconds: (current?.seconds ?? 0) + addSeconds,
    leftAtSeconds:
      typeof update.leftAtSeconds === "number" && Number.isFinite(update.leftAtSeconds)
        ? Math.min(86_400, Math.max(0, update.leftAtSeconds))
        : (current?.leftAtSeconds ?? 0),
    watched: Boolean(current?.watched || watched),
  };
  if (duration > 0) nextVideo.durationSeconds = duration;
  if (
    current &&
    current.seconds === nextVideo.seconds &&
    current.leftAtSeconds === nextVideo.leftAtSeconds &&
    current.watched === nextVideo.watched &&
    current.durationSeconds === nextVideo.durationSeconds &&
    current.title === nextVideo.title
  ) {
    return { progress: opened.progress, visitId: opened.visitId };
  }
  if (index >= 0) videos[index] = nextVideo;
  else videos.push(nextVideo);
  return {
    visitId: opened.visitId,
    progress: commitVisit(
      opened.progress,
      { ...opened.visit, videos: videos.slice(0, VISIT_LIST_CAP.videos) },
      now,
    ),
  };
}

/**
 * Seconds of real playback between two player samples.
 * A jump backward, or forward by more than about 2 seconds, is a seek.
 */
export function videoPlayedSeconds(previous: number | null, next: number): number {
  if (previous == null || !Number.isFinite(previous) || !Number.isFinite(next)) return 0;
  const delta = next - previous;
  if (delta <= 0 || delta > VIDEO_PLAYED_JUMP_SECONDS) return 0;
  return delta;
}

export function formatActiveDuration(seconds: number): string {
  const safe = Math.max(0, seconds);
  if (safe < 1) return "0 min";
  if (safe < 30) return "under 1 min";
  const minutes = Math.round(safe / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours <= 0) return `${minutes} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

const VISIT_ORDINALS: Record<number, string> = {
  3: "third",
  4: "fourth",
  5: "fifth",
  6: "sixth",
  7: "seventh",
  8: "eighth",
  9: "ninth",
  10: "tenth",
};

function visitOrdinal(count: number): string {
  const word = VISIT_ORDINALS[count];
  if (word) return word;
  const mod100 = count % 100;
  const mod10 = count % 10;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : mod10 === 1
        ? "st"
        : mod10 === 2
          ? "nd"
          : mod10 === 3
            ? "rd"
            : "th";
  return `${count}${suffix}`;
}

export function daysBetweenUtc(earlierIso: string, laterIso: string): number {
  const earlier = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00.000Z`);
  const later = Date.parse(`${laterIso.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(earlier) || Number.isNaN(later)) return 0;
  return Math.round((later - earlier) / 86_400_000);
}

/** At most one teacher-facing signal, in the order the product lists them. */
export function describeVisitSignal(input: {
  daysSincePrevious: number | null;
  unfinishedLessonVisits: number | null;
  abandonedVideo: { playedSeconds: number; durationSeconds: number } | null;
}): string | null {
  if (input.daysSincePrevious != null && input.daysSincePrevious >= 7) {
    const days = input.daysSincePrevious;
    return `Back after ${days} ${days === 1 ? "day" : "days"}`;
  }
  if (input.unfinishedLessonVisits != null && input.unfinishedLessonVisits >= 3) {
    return `Same Lektion, ${visitOrdinal(input.unfinishedLessonVisits)} visit, still not finished`;
  }
  const video = input.abandonedVideo;
  if (video && video.durationSeconds > video.playedSeconds) {
    const played = Math.round(video.playedSeconds / 60);
    const total = Math.round(video.durationSeconds / 60);
    if (played >= 1 && total > played) {
      return `Played ${played} min of a ${total} min video and left`;
    }
  }
  return null;
}

/** Milliseconds `timeZone` is ahead of UTC at `ms`. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const field = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour"),
    field("minute"),
    field("second"),
  );
  return wall - Math.floor(ms / 1000) * 1000;
}

/** UTC instant of local midnight on `day` (`YYYY-MM-DD`) in `timeZone`. */
function zoneMidnightMs(day: string, timeZone: string | undefined): number {
  const utcMidnight = Date.parse(`${day}T00:00:00.000Z`);
  if (!timeZone) return utcMidnight;
  const guess = utcMidnight - zoneOffsetMs(utcMidnight, timeZone);
  return utcMidnight - zoneOffsetMs(guess, timeZone);
}

function shiftIsoDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Ranges follow the student's calendar day, else the viewing device's. */
/** Inclusive start and exclusive end of a visit range, as UTC ISO timestamps. `null` means all time. */
export function visitRangeIso(
  range: VisitRange,
  now = new Date(),
  timeZone?: string,
): { fromIso: string; toIso: string } | null {
  const bounds = visitRangeBounds(range, now, timeZone);
  if (!bounds) return null;
  return {
    fromIso: new Date(bounds.startMs).toISOString(),
    toIso: new Date(bounds.endMs).toISOString(),
  };
}

function visitRangeBounds(
  range: VisitRange,
  now: Date,
  timeZone: string | undefined,
): { startMs: number; endMs: number } | null {
  if (range === "all") return null;
  const zone = validTimeZone(timeZone) ?? deviceTimeZone();
  const today = localCalendarDay(now, zone);
  const endMs = zoneMidnightMs(shiftIsoDay(today, 1), zone);
  const firstDay = shiftIsoDay(today, -(VISIT_RANGE_DAYS[range] - 1));
  return { startMs: zoneMidnightMs(firstDay, zone), endMs };
}

function visitOverlaps(visit: Visit, bounds: { startMs: number; endMs: number } | null): boolean {
  if (!bounds) return true;
  const started = Date.parse(visit.startedAt);
  const ended = Date.parse(visit.endedAt);
  if (Number.isNaN(started) || Number.isNaN(ended)) return false;
  return ended >= bounds.startMs && started < bounds.endMs;
}

function dayInBounds(day: string, bounds: { startMs: number; endMs: number } | null): boolean {
  if (!bounds) return true;
  const time = Date.parse(`${day}T12:00:00.000Z`);
  return !Number.isNaN(time) && time >= bounds.startMs && time < bounds.endMs;
}

function hasVisitEra(day: DayActivity): boolean {
  return (
    (day.clips ?? 0) > 0 ||
    (day.exercises ?? 0) > 0 ||
    (day.videoSeconds ?? 0) > 0 ||
    (day.activeSeconds ?? 0) > 0
  );
}

export function selectVisits(
  progress: StoredProgress,
  range: VisitRange,
  now = new Date(),
): Visit[] {
  const bounds = visitRangeBounds(range, now, progress.streakTimeZone);
  return (progress.visits ?? [])
    .filter((visit) => visitOverlaps(visit, bounds))
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

/** Range totals from retained visits, plus daily totals for visits that aged out. */
export function summarizeVisits(
  progress: StoredProgress,
  range: VisitRange,
  now = new Date(),
): VisitSummary {
  const bounds = visitRangeBounds(range, now, progress.streakTimeZone);
  const visits = selectVisits(progress, range, now);
  const clips = new Set<string>();
  const watched = new Set<string>();
  let exercisesCompleted = 0;
  let listeningRuns = 0;
  let videoSeconds = 0;
  let activeSeconds = 0;
  const coveredDays = new Set<string>();

  for (const visit of visits) {
    const day = visitDay(visit);
    if (day) coveredDays.add(day);
    for (const clip of visit.clips) clips.add(`${clip.lessonKey}/${clip.clipId}`);
    exercisesCompleted += visit.exercisesCompleted;
    listeningRuns += visit.listeningRuns;
    activeSeconds += visit.activeSeconds;
    for (const video of visit.videos) {
      videoSeconds += video.seconds;
      if (video.watched) watched.add(video.key);
    }
  }

  for (const [day, entry] of Object.entries(progress.activity ?? {})) {
    if (coveredDays.has(day) || !dayInBounds(day, bounds) || !hasVisitEra(entry)) continue;
    clipsAdd(clips, entry.clips ?? 0);
    exercisesCompleted += entry.exercises ?? 0;
    videoSeconds += entry.videoSeconds ?? 0;
    activeSeconds += entry.activeSeconds ?? 0;
    listeningRuns += entry.practiceRuns ?? 0;
  }

  return {
    activeSeconds,
    visitCount: visits.length,
    clipCount: clips.size,
    exercisesCompleted,
    listeningRuns,
    videoSeconds,
    videosWatched: watched.size,
  };
}

function clipsAdd(clips: Set<string>, count: number): void {
  for (let index = 0; index < count; index += 1) {
    clips.add(`rolled:${clips.size}:${index}`);
  }
}

function practiceDatesFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (day): day is string =>
          typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day),
      ),
    ),
  ].sort();
}

function previousIsoDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Local calendar days this snapshot records as practice, including study clips and passes. */
export function collectPracticeDates(progress: StoredProgress): string[] {
  const dates = new Set<string>();
  const zone = validTimeZone(progress.streakTimeZone);
  const add = (value: string | undefined) => {
    const day = practiceDayKey(value, zone);
    if (day) dates.add(day);
  };

  add(progress.lastPracticeDate);
  for (const day of progress.practiceDates ?? []) add(day);
  for (const entry of Object.values(progress.learn)) {
    add(entry.completedAt);
    add(entry.studyCompletedAt);
  }
  for (const entry of Object.values(progress.interview)) {
    add(entry.completedAt);
  }
  for (const visit of progress.visits ?? []) {
    const overnight = overnightPracticeDay(visit, zone);
    if (overnight) dates.add(overnight);
  }

  for (const day of [...dates]) {
    if (videoOnlyPracticeDay(progress, day, zone)) dates.delete(day);
  }

  return [...dates].sort();
}

function videoTouchesDay(
  progress: StoredProgress,
  day: string,
  zone: string | undefined,
): boolean {
  for (const entry of Object.values(progress.videos)) {
    if (practiceDayKey(entry.updatedAt, zone) === day) return true;
    if (practiceDayKey(entry.watchedAt, zone) === day) return true;
  }
  return false;
}

function visitFinishedWork(visit: Visit): boolean {
  if (visit.clips.length > 0 || visit.exercisesCompleted > 0 || visit.listeningRuns > 0) return true;
  return (visit.exerciseLessons ?? []).some((lesson) => exerciseLessonHasWork(lesson));
}

/** Lesson, interview, study, or practice credit. Opening a video is not credit. */
function dayHasPracticeWork(
  progress: StoredProgress,
  day: string,
  zone: string | undefined,
): boolean {
  for (const entry of Object.values(progress.learn)) {
    if (practiceDayKey(entry.completedAt, zone) === day) return true;
    if (practiceDayKey(entry.studyCompletedAt, zone) === day) return true;
  }
  for (const entry of Object.values(progress.interview)) {
    if (practiceDayKey(entry.completedAt, zone) === day) return true;
  }
  const activity = progress.activity?.[day];
  if (
    activity &&
    ((activity.studyRuns ?? 0) > 0 ||
      (activity.practiceRuns ?? 0) > 0 ||
      (activity.clips ?? 0) > 0 ||
      (activity.exercises ?? 0) > 0)
  ) {
    return true;
  }
  return (progress.visits ?? []).some((visit) => visitCountsForDay(visit, day, zone));
}

/**
 * A study visit that runs past local midnight still counts on the next day,
 * until 06:00. Later than that is a tab left open, not another practice day.
 * The weekly card was marking that next day from XP while the streak dropped
 * it once a video visit landed on the same morning.
 */
const OVERNIGHT_PRACTICE_MINUTES = 6 * 60;

function overnightPracticeDay(visit: Visit, zone: string | undefined): string | null {
  if (!visitFinishedWork(visit)) return null;
  const start = practiceDayKey(visit.startedAt, zone);
  const end = practiceDayKey(visit.endedAt, zone);
  if (!start || !end || previousIsoDate(end) !== start) return null;
  const minutes = localMinutesOfDay(visit.endedAt, zone);
  if (minutes == null || minutes >= OVERNIGHT_PRACTICE_MINUTES) return null;
  return end;
}

function visitCountsForDay(visit: Visit, day: string, zone: string | undefined): boolean {
  if (!visitFinishedWork(visit)) return false;
  if (practiceDayKey(visit.startedAt, zone) === day) return true;
  return overnightPracticeDay(visit, zone) === day;
}

/**
 * A saved practice day that this document can explain only with a video
 * playhead. Days with no visit are kept: that record may be a real session
 * whose visit has aged out.
 */
function videoOnlyPracticeDay(
  progress: StoredProgress,
  day: string,
  zone: string | undefined,
): boolean {
  if (!videoTouchesDay(progress, day, zone)) return false;
  if (dayHasPracticeWork(progress, day, zone)) return false;
  return (progress.visits ?? []).some((visit) => practiceDayKey(visit.startedAt, zone) === day);
}

function datesForStreak(progress: StoredProgress): Set<string> {
  return new Set(collectPracticeDates(progress));
}

/** Consecutive practice days ending on `end` (inclusive). */
function streakEndingOn(dates: ReadonlySet<string>, end: string): number {
  let count = 0;
  let cursor: string | null = end;
  while (cursor && dates.has(cursor)) {
    count += 1;
    cursor = previousIsoDate(cursor);
  }
  return count;
}

function samePracticeDates(left: string[] | undefined, right: string[]): boolean {
  if (!left || left.length !== right.length) return false;
  return left.every((day, index) => day === right[index]);
}

function streakZone(progress: StoredProgress): string | undefined {
  return validTimeZone(progress.streakTimeZone) ?? deviceTimeZone();
}

/**
 * Days the learner still has credit for. The run counts only when they
 * practiced today or yesterday on their local calendar.
 */
export function activeStreakDays(
  progress: StoredProgress,
  now = new Date(),
): number {
  const dates = datesForStreak(progress);
  const today = localCalendarDay(now, streakZone(progress));
  if (dates.has(today)) return streakEndingOn(dates, today);

  const yesterdayIso = previousIsoDate(today);
  return dates.has(yesterdayIso) ? streakEndingOn(dates, yesterdayIso) : 0;
}

export function bumpStreak(progress: StoredProgress, now = new Date()): StoredProgress {
  const timeZone = deviceTimeZone();
  const today = localCalendarDay(now, timeZone);
  const dates = datesForStreak(timeZone ? { ...progress, streakTimeZone: timeZone } : progress);
  dates.add(today);
  const practiceDates = [...dates].sort();
  const streakDays = streakEndingOn(dates, today);
  if (
    progress.lastPracticeDate === today &&
    progress.streakDays === streakDays &&
    progress.streakTimeZone === timeZone &&
    samePracticeDates(progress.practiceDates, practiceDates)
  ) {
    return progress;
  }

  return {
    ...progress,
    practiceDates,
    streakDays,
    lastPracticeDate: today,
    ...(timeZone ? { streakTimeZone: timeZone } : {}),
  };
}

function stampIsToday(value: string | undefined, today: string, timeZone: string | undefined): boolean {
  return practiceDayKey(value, timeZone) === today;
}

/** Another lesson, a study pass, a finished listening run, or an interview already counted today. */
function finishedElsewhereToday(progress: StoredProgress, today: string): boolean {
  const zone = validTimeZone(progress.streakTimeZone);
  for (const entry of Object.entries(progress.learn)) {
    const [, lesson] = entry;
    if (stampIsToday(lesson.studyCompletedAt, today, zone)) return true;
    if (stampIsToday(lesson.completedAt, today, zone)) return true;
  }
  for (const entry of Object.values(progress.interview)) {
    if (stampIsToday(entry.completedAt, today, zone)) return true;
  }
  const day = readDay(progress.activity?.[today]);
  return day.studyRuns > 0 || day.practiceRuns > 0;
}

/**
 * Ending an unfinished practice session drops today only when this session's
 * committed part is the sole reason today counts.
 */
export function dropStreakForUnfinishedSession(
  progress: StoredProgress,
  chapterSlug: string,
  now = new Date(),
): StoredProgress {
  const zone = streakZone(progress);
  const today = localCalendarDay(now, zone);
  const dates = datesForStreak(progress);
  if (!dates.has(today)) return progress;
  if ((progress.learn[chapterSlug]?.runCompletedClipIds.length ?? 0) === 0) return progress;
  if (finishedElsewhereToday(progress, today)) return progress;

  dates.delete(today);
  const practiceDates = [...dates].sort();
  const lastPracticeDate = practiceDates.at(-1);
  const streakDays = lastPracticeDate ? streakEndingOn(dates, lastPracticeDate) : 0;
  const next: StoredProgress = { ...progress, practiceDates, streakDays };
  if (lastPracticeDate) next.lastPracticeDate = lastPracticeDate;
  else delete next.lastPracticeDate;
  return next;
}

/**
 * The one-step jump worth a celebration: today just became a practice day
 * and the active run grew by exactly one (including a restart from 0).
 */
export function streakCelebrationStep(
  before: StoredProgress,
  after: StoredProgress,
  now = new Date(),
): { from: number; to: number } | null {
  const today = localCalendarDay(now, streakZone(after));
  if (after.lastPracticeDate !== today || before.lastPracticeDate === today) return null;
  const from = activeStreakDays(before, now);
  const to = activeStreakDays(after, now);
  if (to !== from + 1) return null;
  return { from, to };
}

export function markClipCompleted(
  progress: StoredProgress,
  berufSlug: string,
  clipId: string,
): StoredProgress {
  const entry = progress.interview[berufSlug] ?? {
    currentClipIndex: 0,
    completedClipIds: [],
  };
  const completedClipIds = entry.completedClipIds.includes(clipId)
    ? entry.completedClipIds
    : [...entry.completedClipIds, clipId];

  const next: StoredProgress = {
    ...progress,
    interview: {
      ...progress.interview,
      [berufSlug]: {
        ...entry,
        currentClipIndex: completedClipIds.length,
        completedClipIds,
      },
    },
  };

  return bumpStreak(next);
}

export function markLearnClipCompleted(
  progress: StoredProgress,
  chapterSlug: string,
  clipId: string,
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  const completedClipIds = entry.completedClipIds.includes(clipId)
    ? entry.completedClipIds
    : [...entry.completedClipIds, clipId];
  const runCompletedClipIds = entry.runCompletedClipIds.includes(clipId)
    ? entry.runCompletedClipIds
    : [...entry.runCompletedClipIds, clipId];

  const next: StoredProgress = {
    ...progress,
    learn: {
      ...progress.learn,
      [chapterSlug]: {
        ...entry,
        currentClipIndex: runCompletedClipIds.length,
        completedClipIds,
        runCompletedClipIds,
      },
    },
  };

  return bumpStreak(next);
}

function withLearnEntry(
  progress: StoredProgress,
  chapterSlug: string,
  entry: LearnProgress,
): StoredProgress {
  return {
    ...progress,
    learn: {
      ...progress.learn,
      [chapterSlug]: entry,
    },
  };
}

function withoutRunCursor(entry: LearnProgress): LearnProgress {
  const next: LearnProgress = {
    currentClipIndex: 0,
    completedClipIds: entry.completedClipIds,
    runCount: entry.runCount,
    runCompletedClipIds: [],
    reviewedClipIds: entry.reviewedClipIds,
    studyRunCount: entry.studyRunCount,
  };
  if (entry.completedAt) next.completedAt = entry.completedAt;
  if (entry.studyCompletedAt) next.studyCompletedAt = entry.studyCompletedAt;
  if (entry.practicePartKeys?.length) next.practicePartKeys = entry.practicePartKeys;
  if (entry.grammarPartKeys?.length) next.grammarPartKeys = entry.grammarPartKeys;
  if (entry.replayParts) next.replayParts = entry.replayParts;
  if (entry.skippedAt) next.skippedAt = entry.skippedAt;
  if (entry.jumpSkip) next.jumpSkip = entry.jumpSkip;
  return next;
}

/**
 * Remember the shuffled order for a review run.
 * Replacing the order starts that run over, so a new shuffle cannot skip clips.
 */
export function setLearnRunOrder(
  progress: StoredProgress,
  chapterSlug: string,
  order: readonly string[],
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  const current = entry.runClipOrder ?? [];
  if (
    current.length === order.length &&
    current.every((id, index) => id === order[index])
  ) {
    return progress;
  }

  return withLearnEntry(progress, chapterSlug, {
    ...entry,
    runClipOrder: [...order],
    runCompletedClipIds: [],
    currentClipIndex: 0,
  });
}

/**
 * Store one finished listening part. Individual clips are not saved until the
 * part ends. `finishRun` records the full pass and clears the run cursor.
 */
export function commitLearnPart(
  progress: StoredProgress,
  chapterSlug: string,
  clipIds: readonly string[],
  options?: { now?: Date; finishRun?: boolean; practicePartKey?: string },
): StoredProgress {
  const now = options?.now ?? new Date();
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  const completedClipIds = unionIds(entry.completedClipIds, clipIds);
  const runCompletedClipIds = unionIds(entry.runCompletedClipIds, clipIds);
  const partKey = options?.practicePartKey;
  let next = bumpStreak(
    withLearnEntry(progress, chapterSlug, {
      ...entry,
      currentClipIndex: runCompletedClipIds.length,
      completedClipIds,
      runCompletedClipIds,
      ...(partKey
        ? { practicePartKeys: unionIds(entry.practicePartKeys ?? [], [partKey]) }
        : {}),
    }),
    now,
  );

  if (!options?.finishRun) return next;

  next = markLearnChapterCompleted(next, chapterSlug, now.toISOString());
  next = incrementLearnRunCount(next, chapterSlug, now);
  const finished = next.learn[chapterSlug] ?? emptyLearnProgress();
  return withLearnEntry(next, chapterSlug, withoutRunCursor(finished));
}

/**
 * Store one finished grammar study or practice part. `lessonComplete` (the
 * caller knows the Lektion's other nodes) stamps the Lektion completed, the
 * way the last practice part of a clip lesson does.
 */
export function commitGrammarPart(
  progress: StoredProgress,
  chapterSlug: string,
  partKey: string,
  options?: { now?: Date; lessonComplete?: boolean },
): StoredProgress {
  const now = options?.now ?? new Date();
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  let next = bumpStreak(
    withLearnEntry(progress, chapterSlug, {
      ...entry,
      grammarPartKeys: unionIds(entry.grammarPartKeys ?? [], [partKey]),
    }),
    now,
  );
  if (options?.lessonComplete) next = markLearnChapterCompleted(next, chapterSlug, now.toISOString());
  return next;
}

/** Stores one grammar world stage. A finished part or review also counts as a practice day. */
export function commitWorldStage(
  progress: StoredProgress,
  topicId: string,
  stage: WorldStageProgress,
  options?: { now?: Date; practised?: boolean },
): StoredProgress {
  const world = progress.grammarWorld ?? { stages: {} };
  const next: StoredProgress = {
    ...progress,
    grammarWorld: { ...world, stages: { ...world.stages, [topicId]: stage } },
  };
  return options?.practised ? bumpStreak(next, options.now ?? new Date()) : next;
}

/** Remembers that Pingu planted the flag on an area, so the scene plays once. */
export function commitWorldSummit(progress: StoredProgress, areaId: string, at: string): StoredProgress {
  const world = progress.grammarWorld ?? { stages: {} };
  if (world.summits?.[areaId]) return progress;
  return { ...progress, grammarWorld: { ...world, summits: { ...world.summits, [areaId]: at } } };
}

/**
 * Stamp a chapter as completed the first time the student finishes every clip.
 * Later calls are ignored so the original completion date is kept.
 */
export function markLearnChapterCompleted(
  progress: StoredProgress,
  chapterSlug: string,
  completedAt = new Date().toISOString(),
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  if (entry.completedAt) {
    return progress;
  }

  return {
    ...progress,
    learn: {
      ...progress.learn,
      [chapterSlug]: {
        ...entry,
        completedAt: entry.completedAt ?? completedAt,
      },
    },
  };
}

/**
 * A passed jump test: every clip counts as studied and practised, every video
 * as watched, and the Lektion as completed once, so the next Lektion opens and
 * later replays pay rerun XP. Stamps already set keep their dates.
 */
export function completeLessonByJump(
  progress: StoredProgress,
  chapterSlug: string,
  input: { clipIds: readonly string[]; videoKeys: readonly string[]; now?: Date },
): StoredProgress {
  const now = input.now ?? new Date();
  const stamp = now.toISOString();
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  const completedClipIds = unionIds(entry.completedClipIds, input.clipIds);
  const reviewedClipIds = unionIds(entry.reviewedClipIds, input.clipIds);
  const studyAlready = Boolean(entry.studyCompletedAt) || entry.studyRunCount >= 1;
  const practiceAlready = Boolean(entry.completedAt) || entry.runCount >= 1;
  const missing = (have: readonly string[], all: readonly string[]) => {
    const owned = new Set(have);
    return all.filter((id) => id.length > 0 && !owned.has(id));
  };
  const jumpSkip: JumpSkip = entry.jumpSkip ?? {
    studyClipIds: studyAlready ? [] : missing(entry.reviewedClipIds, input.clipIds),
    practiceClipIds: practiceAlready ? [] : missing(entry.completedClipIds, input.clipIds),
    videoKeys: input.videoKeys.filter((key) => key.length > 0 && !progress.videos[key]?.watchedAt),
  };
  let next = withLearnEntry(
    progress,
    chapterSlug,
    withoutRunCursor({
      ...entry,
      completedClipIds,
      reviewedClipIds,
      runCount: Math.max(1, entry.runCount),
      studyRunCount: Math.max(1, entry.studyRunCount),
      completedAt: entry.completedAt ?? stamp,
      studyCompletedAt: entry.studyCompletedAt ?? stamp,
      skippedAt: entry.skippedAt ?? stamp,
      jumpSkip,
    }),
  );
  for (const key of input.videoKeys) {
    if (next.videos[key]?.watchedAt) continue;
    next = setLessonVideoWatched(next, key, true, stamp);
  }
  return bumpStreak(recordDayRun(next, "practiceRuns", now), now);
}

export function incrementLearnRunCount(
  progress: StoredProgress,
  chapterSlug: string,
  now = new Date(),
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();

  return recordDayRun(
    {
      ...progress,
      learn: {
        ...progress.learn,
        [chapterSlug]: {
          ...entry,
          runCount: entry.runCount + 1,
        },
      },
    },
    "practiceRuns",
    now,
  );
}

/**
 * Count one finished study pass and stamp the chapter the first time.
 * Later passes keep the original completion date.
 */
export function incrementStudyRunCount(
  progress: StoredProgress,
  chapterSlug: string,
  completedAt = new Date().toISOString(),
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();

  const completedOn = dateFromStamp(completedAt);
  return bumpStreak(
    recordDayRun(
      {
        ...progress,
        learn: {
          ...progress.learn,
          [chapterSlug]: {
            ...entry,
            studyRunCount: entry.studyRunCount + 1,
            studyCompletedAt: entry.studyCompletedAt ?? completedAt,
          },
        },
      },
      "studyRuns",
      completedOn,
    ),
    completedOn,
  );
}

export function markLearnClipReviewed(
  progress: StoredProgress,
  chapterSlug: string,
  clipId: string,
  now = new Date(),
): StoredProgress {
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  const next = entry.reviewedClipIds.includes(clipId)
    ? progress
    : withLearnEntry(progress, chapterSlug, {
        ...entry,
        reviewedClipIds: [...entry.reviewedClipIds, clipId],
      });

  return bumpStreak(next, now);
}

/** Save every clip in a study part at once. An unfinished part is not written. */
export function commitStudyPart(
  progress: StoredProgress,
  chapterSlug: string,
  clipIds: readonly string[],
  now = new Date(),
): StoredProgress {
  if (clipIds.length === 0) return progress;
  const entry = progress.learn[chapterSlug] ?? emptyLearnProgress();
  return bumpStreak(
    withLearnEntry(progress, chapterSlug, {
      ...entry,
      reviewedClipIds: unionIds(entry.reviewedClipIds, clipIds),
    }),
    now,
  );
}

/**
 * Drop reviews that sit in an unfinished study part.
 * A finished lesson is left as stored, including an empty replay.
 */
export function settleStudyReviewedClips(
  progress: StoredProgress,
  chapterSlug: string,
  clips: readonly { id: string }[],
): StoredProgress {
  const entry = progress.learn[chapterSlug];
  if (!entry || isStudyChapterCompleted(progress, chapterSlug)) return progress;
  const kept = settledStudyReviewedIds(clips, entry.reviewedClipIds);
  if (sameIdSet(kept, entry.reviewedClipIds)) return progress;
  return withLearnEntry(progress, chapterSlug, {
    ...entry,
    reviewedClipIds: kept,
  });
}

function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const seen = new Set(left);
  return right.every((id) => seen.has(id));
}

/** Drop reviews for one study part. Hearing progress and other parts stay. */
export function clearReviewedClips(
  progress: StoredProgress,
  chapterSlug: string,
  clipIds: readonly string[],
): StoredProgress {
  const entry = progress.learn[chapterSlug];
  if (!entry || clipIds.length === 0) return progress;
  const drop = new Set(clipIds);
  return withLearnEntry(progress, chapterSlug, {
    ...entry,
    reviewedClipIds: entry.reviewedClipIds.filter((id) => !drop.has(id)),
  });
}

/** Clears study / flashcard reviews. Hearing-exercise progress is kept. */
export function resetLearnStudyProgress(
  progress: StoredProgress,
  chapterSlug: string,
): StoredProgress {
  const entry = progress.learn[chapterSlug];
  if (!entry) return progress;

  return {
    ...progress,
    learn: {
      ...progress.learn,
      [chapterSlug]: {
        ...entry,
        reviewedClipIds: [],
      },
    },
  };
}

export function learnReviewedClipIds(
  progress: StoredProgress,
  chapterSlug: string,
): string[] {
  return progress.learn[chapterSlug]?.reviewedClipIds ?? [];
}

/** First clip the student has not reviewed yet, in catalog order. */
export function firstUnreviewedIndex<T extends { id: string }>(
  clips: readonly T[],
  reviewedClipIds: readonly string[],
): number {
  const done = new Set(reviewedClipIds);
  const index = clips.findIndex((clip) => !done.has(clip.id));
  return index === -1 ? clips.length : index;
}

export function isLearnChapterCompleted(
  progress: StoredProgress,
  chapterSlug: string,
): boolean {
  return Boolean(progress.learn[chapterSlug]?.completedAt);
}

export function resetBerufProgress(
  progress: StoredProgress,
  berufSlug: string,
): StoredProgress {
  const next: StoredProgress = {
    ...progress,
    interview: {
      ...progress.interview,
      [berufSlug]: {
        currentClipIndex: 0,
        completedClipIds: [],
      },
    },
  };

  return next;
}

/** Clears clip progress but keeps the permanent completion stamp. */
export function resetLearnProgress(
  progress: StoredProgress,
  chapterSlug: string,
): StoredProgress {
  const existing = progress.learn[chapterSlug];
  const completedAt = existing?.completedAt;
  const next: StoredProgress = {
    ...progress,
    learn: {
      ...progress.learn,
      [chapterSlug]: {
        currentClipIndex: 0,
        completedClipIds: existing?.completedClipIds ?? [],
        runCompletedClipIds: [],
        runCount: existing?.runCount ?? 0,
        reviewedClipIds: existing?.reviewedClipIds ?? [],
        studyRunCount: existing?.studyRunCount ?? 0,
        ...(existing?.practicePartKeys?.length
          ? { practicePartKeys: existing.practicePartKeys }
          : {}),
        ...(existing?.grammarPartKeys?.length
          ? { grammarPartKeys: existing.grammarPartKeys }
          : {}),
        ...replayPartsField(existing?.replayParts),
        ...(completedAt ? { completedAt } : {}),
        ...(existing?.studyCompletedAt
          ? { studyCompletedAt: existing.studyCompletedAt }
          : {}),
        ...(existing?.skippedAt ? { skippedAt: existing.skippedAt } : {}),
        ...jumpSkipField(existing?.jumpSkip),
      },
    },
  };

  return next;
}

export function learnRunCount(
  progress: StoredProgress,
  chapterSlug: string,
): number {
  return progress.learn[chapterSlug]?.runCount ?? 0;
}

export function learnStudyRunCount(
  progress: StoredProgress,
  chapterSlug: string,
): number {
  return progress.learn[chapterSlug]?.studyRunCount ?? 0;
}

/** True after the student has finished every study card at least once. */
export function isStudyChapterCompleted(
  progress: StoredProgress,
  chapterSlug: string,
): boolean {
  const entry = progress.learn[chapterSlug];
  return Boolean(entry?.studyCompletedAt) || (entry?.studyRunCount ?? 0) > 0;
}

export type StudyUnlockChapter = {
  slug: string;
  clipCount: number;
  /** Key in `progress.learn` (see cefrLearnKey). Defaults to the slug. */
  progressKey?: string;
};

export type StudyUnlockLevel = {
  slug: string;
  chapters: readonly StudyUnlockChapter[];
};

/**
 * Study session for the earliest unlocked lesson the learner can open.
 * A lesson with clips stays locked until every earlier lesson with clips is
 * complete. An unfinished study pass wins over a finished one.
 */
export function firstUnlockedStudyHref(
  progress: StoredProgress,
  levels: readonly StudyUnlockLevel[],
  unlockedLevelSlugs: readonly string[],
): `/learn/${string}/${string}/study` | null {
  const granted = new Set(unlockedLevelSlugs);
  let firstOpen: `/learn/${string}/${string}/study` | null = null;
  for (const level of levels) {
    if (!granted.has(level.slug)) continue;
    const chapters = level.chapters;
    for (let index = 0; index < chapters.length; index += 1) {
      const chapter = chapters[index];
      if (!chapter || chapter.clipCount <= 0) continue;
      const blocked = chapters
        .slice(0, index)
        .some(
          (previous) =>
            previous.clipCount > 0 &&
            !isLearnChapterCompleted(progress, previous.progressKey ?? previous.slug),
        );
      if (blocked) continue;
      const href = `/learn/${level.slug}/${chapter.slug}/study` as const;
      if (!isStudyChapterCompleted(progress, chapter.progressKey ?? chapter.slug)) return href;
      if (!firstOpen) firstOpen = href;
    }
  }
  return firstOpen;
}

export function learnRunCompletedClipIds(
  progress: StoredProgress,
  chapterSlug: string,
): string[] {
  return progress.learn[chapterSlug]?.runCompletedClipIds ?? [];
}

export function learnProgressKey(levelSlug: string, chapterSlug: string): string {
  return `${levelSlug}/${chapterSlug}`;
}

function shuffleItems<T>(items: readonly T[]): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const current = shuffled[i];
    shuffled[i] = shuffled[j] as T;
    shuffled[j] = current as T;
  }
  return shuffled;
}

/** Clips the student has not yet answered correctly, in a fresh random order. */
export function practiceQueue<T extends { id: string }>(
  clips: readonly T[],
  completedClipIds: readonly string[],
): T[] {
  const done = new Set(completedClipIds);
  return shuffleItems(clips.filter((clip) => !done.has(clip.id)));
}

/**
 * Clip order for a Lektion session.
 * First pass: catalog order from the JSON file, resuming past finished clips.
 * Review (chapter already completed once): the whole chapter, freshly shuffled.
 */
export function learnQueue<T extends { id: string }>(
  clips: readonly T[],
  completedClipIds: readonly string[],
  review: boolean,
): T[] {
  const done = new Set(completedClipIds);
  if (review) {
    return shuffleItems(clips.filter((clip) => !done.has(clip.id)));
  }
  return clips.filter((clip) => !done.has(clip.id));
}

function asOrderClip(clip: {
  id: string;
  script?: string;
  translationVi?: string;
  sentenceOrder?: boolean;
  answer?: string;
  replies?: OrderSourceClip["replies"];
  imageUrl?: string;
  gaps?: OrderSourceClip["gaps"];
  conjugation?: OrderSourceClip["conjugation"];
  perfectConjugation?: OrderSourceClip["perfectConjugation"];
  konjunktivIIConjugation?: OrderSourceClip["konjunktivIIConjugation"];
}): OrderSourceClip {
  return {
    id: clip.id,
    script: clip.script ?? "",
    ...(clip.translationVi !== undefined ? { translationVi: clip.translationVi } : {}),
    ...(clip.sentenceOrder !== undefined ? { sentenceOrder: clip.sentenceOrder } : {}),
    ...(clip.answer !== undefined ? { answer: clip.answer } : {}),
    ...(clip.replies !== undefined ? { replies: clip.replies } : {}),
    ...(clip.imageUrl !== undefined ? { imageUrl: clip.imageUrl } : {}),
    ...(clip.gaps !== undefined ? { gaps: clip.gaps } : {}),
    ...(clip.conjugation !== undefined ? { conjugation: clip.conjugation } : {}),
    ...(clip.perfectConjugation !== undefined
      ? { perfectConjugation: clip.perfectConjugation }
      : {}),
    ...(clip.konjunktivIIConjugation !== undefined
      ? { konjunktivIIConjugation: clip.konjunktivIIConjugation }
      : {}),
  };
}

/** Fewest clips one practice part may hold. A shorter lesson stays one part. */
export const MIN_PRACTICE_CLIPS = 6;

/**
 * Largest clip count a part may have.
 * When the card cap already allows the clip minimum, that cap is the bound.
 * When 6 clips already pass 20 cards, the bound is the minimum: a part grows
 * no further, because more clips would only add cards.
 */
function partClipBound(maxPerPart: number, minPerPart: number): number {
  const max = Math.max(1, maxPerPart);
  const min = Math.max(1, minPerPart);
  return max >= min ? max : min;
}

/**
 * Part count and the size of each part.
 * An even split is used when every part can stay inside the bound and still
 * reach the clip minimum. Otherwise parts are filled to the bound and a
 * shorter tail is left as the last part, instead of spreading those clips
 * onto earlier parts.
 */
function partLayout(
  total: number,
  maxPerPart: number,
  minPerPart: number,
): { count: number; size: (partNumber: number) => number } {
  if (total <= 0) return { count: 0, size: () => 0 };
  const min = Math.max(1, minPerPart);
  const bound = partClipBound(maxPerPart, minPerPart);
  if (total <= bound) return { count: 1, size: () => total };

  const evenCount = Math.ceil(total / bound);
  const smallest = Math.floor(total / evenCount);
  if (smallest >= min) {
    const base = Math.floor(total / evenCount);
    const extra = total % evenCount;
    return {
      count: evenCount,
      size: (partNumber) => base + (partNumber - 1 < extra ? 1 : 0),
    };
  }

  const full = Math.floor(total / bound);
  const remainder = total % bound;
  if (remainder === 0) return { count: full, size: () => bound };
  return {
    count: full + 1,
    size: (partNumber) => (partNumber <= full ? bound : remainder),
  };
}

/**
 * How many parts a lesson becomes.
 * Parts stay within the card cap when that still leaves at least
 * `minPerPart` clips. When the card cap is below that minimum, parts are
 * exactly the minimum, plus a shorter tail.
 */
export function listeningPartCount(
  totalQuestions: number,
  maxPerPart: number = MAX_PRACTICE_CARDS,
  minPerPart: number = MIN_PRACTICE_CLIPS,
): number {
  return partLayout(totalQuestions, maxPerPart, minPerPart).count;
}

/**
 * Clip ids that belong to work the learner already finished.
 * A finished lesson includes every current clip. A finished prefix includes
 * clips inserted into that prefix. Clips after the last finished id stay new.
 * An empty finished list on a finished study lesson is a replay in progress
 * and is left empty so "Xem lại" is not filled back in.
 */
export function withFinishedCatalogClips(
  clipIds: readonly string[],
  finishedIds: readonly string[],
  unitFinished: boolean,
  options?: { keepEmptyReplay?: boolean },
): readonly string[] {
  if (options?.keepEmptyReplay && unitFinished && finishedIds.length === 0) {
    return finishedIds;
  }
  if (clipIds.length === 0) return finishedIds;
  const inside = unitFinished
    ? clipIds
    : finishedPrefix(clipIds, finishedIds);
  if (inside.length === 0) return finishedIds;
  const have = new Set(finishedIds);
  if (inside.every((id) => have.has(id))) return finishedIds;
  return unionIds(finishedIds, inside);
}

function finishedPrefix(
  clipIds: readonly string[],
  finishedIds: readonly string[],
): readonly string[] {
  const done = new Set(finishedIds);
  let lastFinished = -1;
  for (let index = 0; index < clipIds.length; index += 1) {
    const id = clipIds[index];
    if (id && done.has(id)) lastFinished = index;
  }
  if (lastFinished < 0) return [];
  return clipIds.slice(0, lastFinished + 1);
}

export type LessonClipCatalog = {
  chapterSlug: string;
  clipIds: readonly string[];
};

/**
 * A1.1 Lektion 3 Block A/B: stand-alone person-form clips became five
 * conjugation host cards. Mid-lesson users who already cleared any of a
 * host's old person ids get that host marked done. Stamps stay as-is.
 */
const LEKTION_3_BLOCK_AB_HOST_REMAP: ReadonlyArray<{
  hostId: string;
  legacyIds: readonly string[];
}> = [
  {
    hostId: "a11-tag3-machen",
    legacyIds: [
      "a11-tag3-01-ich-mache",
      "a11-tag3-04-du-machst",
      "a11-tag3-07-er-macht",
      "a11-tag3-10-sie-macht",
      "a11-tag3-13-es-macht",
      "a11-tag3-16-wir-machen",
      "a11-tag3-19-ihr-macht",
      "a11-tag3-22-sie-Sie-machen",
    ],
  },
  {
    hostId: "a11-tag3-kommen",
    legacyIds: [
      "a11-tag3-02-ich-komme",
      "a11-tag3-05-du-kommst",
      "a11-tag3-08-er-kommt",
      "a11-tag3-11-sie-kommt",
      "a11-tag3-14-es-kommt",
      "a11-tag3-17-wir-kommen",
      "a11-tag3-20-ihr-kommt",
      "a11-tag3-23-sie-Sie-kommen",
    ],
  },
  {
    hostId: "a11-tag3-gehen",
    legacyIds: [
      "a11-tag3-03-ich-gehe",
      "a11-tag3-06-du-gehst",
      "a11-tag3-09-er-geht",
      "a11-tag3-12-sie-geht",
      "a11-tag3-15-es-geht",
      "a11-tag3-18-wir-gehen",
      "a11-tag3-21-ihr-geht",
      "a11-tag3-24-sie-Sie-gehen",
    ],
  },
  {
    hostId: "a11-tag3-sein",
    legacyIds: [
      "a11-tag3-25-ich-bin",
      "a11-tag3-27-du-bist",
      "a11-tag3-29-er-ist",
      "a11-tag3-31-sie-ist",
      "a11-tag3-33-es-ist",
      "a11-tag3-35-wir-sind",
      "a11-tag3-37-ihr-seid",
      "a11-tag3-39-sie-Sie-sind",
    ],
  },
  {
    hostId: "a11-tag3-haben",
    legacyIds: [
      "a11-tag3-26-ich-habe",
      "a11-tag3-28-du-hast",
      "a11-tag3-30-er-hat",
      "a11-tag3-32-sie-hat",
      "a11-tag3-34-es-hat",
      "a11-tag3-36-wir-haben",
      "a11-tag3-38-ihr-habt",
      "a11-tag3-40-sie-Sie-haben",
    ],
  },
];

const LEKTION_3_BLOCK_AB_LEGACY_IDS = new Set(
  LEKTION_3_BLOCK_AB_HOST_REMAP.flatMap((row) => row.legacyIds),
);

function remapLektion3BlockAbHosts(entry: LearnProgress): LearnProgress {
  const addCompleted: string[] = [];
  const addReviewed: string[] = [];
  const addRun: string[] = [];
  for (const { hostId, legacyIds } of LEKTION_3_BLOCK_AB_HOST_REMAP) {
    if (legacyIds.some((id) => entry.completedClipIds.includes(id))) {
      addCompleted.push(hostId);
    }
    if (legacyIds.some((id) => entry.reviewedClipIds.includes(id))) {
      addReviewed.push(hostId);
    }
    if (legacyIds.some((id) => entry.runCompletedClipIds.includes(id))) {
      addRun.push(hostId);
    }
  }
  const drop = LEKTION_3_BLOCK_AB_LEGACY_IDS;
  const hadLegacy =
    entry.completedClipIds.some((id) => drop.has(id)) ||
    entry.reviewedClipIds.some((id) => drop.has(id)) ||
    entry.runCompletedClipIds.some((id) => drop.has(id));
  if (!hadLegacy) return entry;
  const completedClipIds = unionIds(withoutIds(entry.completedClipIds, drop), addCompleted);
  return {
    ...entry,
    completedClipIds,
    reviewedClipIds: unionIds(withoutIds(entry.reviewedClipIds, drop), addReviewed),
    runCompletedClipIds: unionIds(withoutIds(entry.runCompletedClipIds, drop), addRun),
    currentClipIndex: completedClipIds.length,
  };
}

/**
 * Mark clips added to a finished lesson, or inserted into an already finished
 * stretch of one, as completed and studied. Appended clips in an unfinished
 * lesson stay unfinished.
 */
export function absorbAddedLessonClips(
  progress: StoredProgress,
  lessons: readonly LessonClipCatalog[],
): StoredProgress {
  let next = progress;
  for (const lesson of lessons) {
    if (lesson.clipIds.length === 0) continue;
    let entry = next.learn[lesson.chapterSlug];
    if (!entry) continue;
    if (lesson.chapterSlug === "lektion-3") {
      const remapped = remapLektion3BlockAbHosts(entry);
      if (remapped !== entry) {
        next = withLearnEntry(next, lesson.chapterSlug, remapped);
        entry = remapped;
      }
    }
    const completedClipIds = withFinishedCatalogClips(
      lesson.clipIds,
      entry.completedClipIds,
      Boolean(entry.completedAt),
    );
    const studyFinished = isStudyChapterCompleted(next, lesson.chapterSlug);
    const reviewedClipIds = withFinishedCatalogClips(
      lesson.clipIds,
      entry.reviewedClipIds,
      studyFinished,
      { keepEmptyReplay: true },
    );
    if (
      completedClipIds === entry.completedClipIds &&
      reviewedClipIds === entry.reviewedClipIds
    ) {
      continue;
    }
    next = withLearnEntry(next, lesson.chapterSlug, {
      ...entry,
      completedClipIds: [...completedClipIds],
      reviewedClipIds: [...reviewedClipIds],
      currentClipIndex: completedClipIds.length,
    });
  }
  return next;
}

/**
 * Keep an in-progress review when the only catalog change is clips already
 * marked finished. Returns null when the stored order should be replaced.
 */
export function preservedReviewOrder(
  clipIds: readonly string[],
  storedOrder: readonly string[] | null | undefined,
  completedIds: readonly string[],
): string[] | null {
  if (!storedOrder || storedOrder.length === 0) return null;
  const catalog = new Set(clipIds);
  const seen = new Set<string>();
  for (const id of storedOrder) {
    if (!catalog.has(id) || seen.has(id)) return null;
    seen.add(id);
  }
  const added = clipIds.filter((id) => !seen.has(id));
  if (added.length === 0) return null;
  const done = new Set(completedIds);
  if (!added.every((id) => done.has(id))) return null;
  return [...storedOrder];
}

/**
 * Split clips into contiguous parts.
 * A lesson that fits in the card cap is one part. Practice parts aim for at
 * most 20 cards and at least 6 clips. When 6 clips already pass 20 cards,
 * each part is 6 clips and the leftover tail stays short. Those leftover
 * clips are not spread onto earlier parts, which is what turned a 6-clip
 * part into 8.
 * Pass `maxPerPart` to reuse the parent lesson's cap for a finished prefix
 * or an open suffix, so a lighter stretch is not dealt as a longer run.
 * Pass `minPerPart` of 1 for study, which has no clip minimum.
 */
export function splitListeningParts<
  T extends {
    id: string;
    script?: string;
    translationVi?: string;
    sentenceOrder?: boolean;
  },
>(clips: readonly T[], maxPerPart?: number, minPerPart: number = MIN_PRACTICE_CLIPS): T[][] {
  if (clips.length === 0) return [];
  const max = Math.max(
    1,
    maxPerPart ?? maxClipsPerPracticePart(clips.map(asOrderClip)),
  );
  const layout = partLayout(clips.length, max, minPerPart);
  if (layout.count <= 1) return [clips.slice()];

  const parts: T[][] = [];
  let index = 0;
  for (let part = 1; part <= layout.count; part += 1) {
    const size = layout.size(part);
    parts.push(clips.slice(index, index + size));
    index += size;
  }
  return parts;
}

/**
 * First-pass parts still left to play. Finished clips stay in earlier parts
 * and are not dealt again when later clips are added.
 */
export function openListeningParts<
  T extends {
    id: string;
    script?: string;
    translationVi?: string;
    sentenceOrder?: boolean;
  },
>(
  clips: readonly T[],
  completedIds: readonly string[],
): { parts: T[][]; partNumber: number; partCount: number } {
  const maxPerPart = maxClipsPerPracticePart(clips.map(asOrderClip));
  const done = new Set(completedIds);
  const firstOpen = clips.findIndex((clip) => !done.has(clip.id));
  if (firstOpen < 0) {
    const parts = splitListeningParts(clips, maxPerPart);
    return { parts, partNumber: 1, partCount: parts.length };
  }
  const prefix = clips.slice(0, firstOpen);
  const suffix = clips.slice(firstOpen);
  const prefixParts = prefix.length > 0 ? splitListeningParts(prefix, maxPerPart) : [];
  const suffixParts = splitListeningParts(suffix, maxPerPart);
  return {
    parts: suffixParts,
    partNumber: prefixParts.length + 1,
    partCount: prefixParts.length + suffixParts.length,
  };
}

/**
 * Clip count for one part. Review runs shuffle first, so the ids change and
 * the size does not. `maxPerPart` must be the lesson's card cap; without it,
 * each clip is treated as one card.
 */
export function listeningPartSize(
  totalClips: number,
  partNumber: number,
  partCount: number,
  maxPerPart: number = MAX_PRACTICE_CARDS,
  minPerPart: number = MIN_PRACTICE_CLIPS,
): number | null {
  if (totalClips <= 0 || partNumber < 1 || partCount < 1) return null;
  const layout = partLayout(totalClips, maxPerPart, minPerPart);
  if (layout.count !== partCount || partNumber > layout.count) return null;
  return layout.size(partNumber);
}

/** Most clips one study node may hold. Parts stay as even as that cap allows. */
export const MAX_STUDY_CLIPS = 12;

export function studyPartCount(totalClips: number): number {
  return listeningPartCount(totalClips, MAX_STUDY_CLIPS, 1);
}

/** Even contiguous study parts. A lesson that already fits is one part. */
export function splitStudyParts<T extends { id: string }>(clips: readonly T[]): T[][] {
  return splitListeningParts(clips, MAX_STUDY_CLIPS, 1);
}

export function studyPartSize(
  totalClips: number,
  partNumber: number,
  partCount: number,
): number | null {
  return listeningPartSize(totalClips, partNumber, partCount, MAX_STUDY_CLIPS, 1);
}

/** 1-based part to play. One past the last part when every part is already finished. */
export function firstIncompleteStudyPart<T extends { id: string }>(
  parts: readonly (readonly T[])[],
  reviewedIds: readonly string[],
): number {
  if (parts.length === 0) return 1;
  const done = new Set(reviewedIds);
  const index = parts.findIndex((part) => part.some((clip) => !done.has(clip.id)));
  return index < 0 ? parts.length + 1 : index + 1;
}

/**
 * Reviews that belong to finished study parts.
 * Counting stops at the first unfinished part, so a part left in the middle
 * does not count and its clips are dropped.
 */
export function settledStudyReviewedIds<T extends { id: string }>(
  clips: readonly T[],
  reviewedIds: readonly string[],
): string[] {
  const done = new Set(reviewedIds);
  const kept: string[] = [];
  for (const part of splitStudyParts(clips)) {
    if (part.length === 0 || !part.every((clip) => done.has(clip.id))) break;
    for (const clip of part) kept.push(clip.id);
  }
  return kept;
}

export type NextPart = {
  partNumber: number;
  partCount: number;
  /** Clips the learner will see if they start now. */
  clips: { id: string; script?: string }[];
  /** A later pass of a lesson that was already finished once. */
  rerun: boolean;
  /** The stored pass is complete, so starting clears it and begins at part 1. */
  freshReplay: boolean;
};

/**
 * The study part a tap would open.
 * A finished lesson offers part 1 of a new pass. A pass already underway
 * offers the first part that still has an unreviewed clip.
 */
export function nextStudyPart<T extends { id: string; script?: string }>(
  clips: readonly T[],
  reviewedIds: readonly string[],
  studyRunCount: number,
): NextPart | null {
  const parts = splitStudyParts(clips);
  if (parts.length === 0) return null;
  const finished = studyRunCount > 0;
  const replaying = finished && reviewedIds.length === 0;
  const settled = finished ? reviewedIds : settledStudyReviewedIds(clips, reviewedIds);
  const open = replaying ? 1 : firstIncompleteStudyPart(parts, settled);
  const freshReplay = finished && !replaying && open > parts.length;
  const partNumber = freshReplay ? 1 : Math.min(open, parts.length);
  const part = parts[partNumber - 1] ?? [];
  return {
    partNumber,
    partCount: parts.length,
    clips: part.map((clip) => ({ id: clip.id, script: clip.script })),
    rerun: finished,
    freshReplay,
  };
}

/**
 * The listening part a tap would open.
 * The first pass follows catalog order. A later pass follows the stored
 * shuffle, or part 1 of a new shuffle when that pass is not underway.
 */
export function nextListeningPart<
  T extends {
    id: string;
    script?: string;
    translationVi?: string;
    sentenceOrder?: boolean;
  },
>(
  clips: readonly T[],
  completedIds: readonly string[],
  runCount: number,
  runOrder: readonly string[] | null | undefined,
  runCompletedIds: readonly string[],
): NextPart | null {
  if (clips.length === 0) return null;
  if (runCount <= 0) {
    const open = openListeningParts(clips, completedIds);
    const part = open.parts[0] ?? [];
    return {
      partNumber: open.partNumber,
      partCount: open.partCount,
      clips: part.map((clip) => ({ id: clip.id, script: clip.script })),
      rerun: false,
      freshReplay: false,
    };
  }

  if (!runOrder || !sameClipOrderSet(clips, runOrder)) {
    const parts = splitListeningParts(clips);
    const part = parts[0] ?? [];
    return {
      partNumber: 1,
      partCount: parts.length,
      clips: part.map((clip) => ({ id: clip.id, script: clip.script })),
      rerun: true,
      freshReplay: true,
    };
  }

  const ordered = clipsInStoredOrder(clips, runOrder);
  const parts = splitListeningParts(ordered);
  const index = firstIncompletePartIndex(parts, runCompletedIds);
  if (index < 0) {
    const fresh = splitListeningParts(clips);
    const part = fresh[0] ?? [];
    return {
      partNumber: 1,
      partCount: fresh.length,
      clips: part.map((clip) => ({ id: clip.id, script: clip.script })),
      rerun: true,
      freshReplay: true,
    };
  }
  const part = parts[index] ?? [];
  return {
    partNumber: index + 1,
    partCount: parts.length,
    clips: part.map((clip) => ({ id: clip.id, script: clip.script })),
    rerun: true,
    freshReplay: false,
  };
}

export function completedStudyPartCount<T extends { id: string }>(
  clips: readonly T[],
  reviewedIds: readonly string[],
): { done: number; total: number } {
  const parts = splitStudyParts(clips);
  if (parts.length === 0) return { done: 0, total: 0 };
  const open = firstIncompleteStudyPart(parts, settledStudyReviewedIds(clips, reviewedIds));
  return { done: Math.min(open, parts.length + 1) - 1, total: parts.length };
}

/**
 * Most study parts one Lektion trail node holds. The practice node after it
 * covers the same clips. Two keeps a practice node within 5 parts of 20 cards.
 */
export const PARTS_PER_NODE = 2;

export type LessonNodeKind = "study" | "practice";

/**
 * Study parts grouped into trail nodes, in catalog order.
 * Nodes are as even as the cap allows, so the last node is at most one part
 * shorter than the others: 5 parts are 2 + 2 + 1.
 * Practice node N deals the cards of the clips in study node N.
 */
export function lessonNodeParts<T extends { id: string }>(clips: readonly T[]): T[][][] {
  const parts = splitStudyParts(clips);
  if (parts.length === 0) return [];
  const nodeCount = Math.ceil(parts.length / PARTS_PER_NODE);
  const base = Math.floor(parts.length / nodeCount);
  const extra = parts.length % nodeCount;
  const nodes: T[][][] = [];
  let index = 0;
  for (let node = 0; node < nodeCount; node += 1) {
    const size = base + (node < extra ? 1 : 0);
    nodes.push(parts.slice(index, index + size));
    index += size;
  }
  return nodes;
}

/**
 * One practice part of a trail node, cut from that node's card deck.
 * Cards of one clip can fall into two parts, so a part is stored by its key.
 */
export type PracticeNodePart = {
  /** Names this exact run of cards. A saved key stops matching once the cards change. */
  key: string;
  /** Clips with a card in this part, in deck order. */
  clipIds: string[];
  /** Clips whose last card is in this part. Finishing the part completes them. */
  completes: string[];
  cardCount: number;
};

export type LessonPathState = {
  reviewedClipIds: readonly string[];
  completedClipIds: readonly string[];
  /** A full study pass is stored, so every study node counts as done. */
  studyFinished: boolean;
  /** The Lektion is completed, so every practice node counts as done. */
  practiceFinished: boolean;
  /**
   * Practice parts per practice node, cut from each node's cards. Without it
   * practice part N covers study part N.
   */
  practiceParts?: readonly (readonly PracticeNodePart[])[];
  /** Keys of practice parts the learner finished. */
  practicePartKeys?: readonly string[];
};

export type LessonPathNode<T extends { id: string }> = {
  kind: LessonNodeKind;
  /** 1-based. Study node N and practice node N cover the same clips. */
  node: number;
  nodeCount: number;
  /** Lesson-wide number of this node's first part. */
  firstPart: number;
  /** Parts of this kind across the whole Lektion. Part numbers sent with runs and XP use this. */
  lessonPartCount: number;
  /** Clips of each part. A clip can sit in two practice parts. */
  parts: T[][];
  /** Practice parts cut from cards. Null on study nodes and on practice without a card layout. */
  practiceParts: PracticeNodePart[] | null;
  /** Done state of each part, in order. */
  partDone: boolean[];
  partsDone: number;
  clipsDone: number;
  clipCount: number;
  done: boolean;
};

/**
 * The Lektion trail without videos: Study 1, Practice 1, Study 2, Practice 2...
 * A study part is done once every clip in it is reviewed. A practice part cut
 * from cards is done once its key is stored, or once every clip with a card in
 * it is completed, so practice saved under the old parts still counts.
 */
export function lessonPathNodes<T extends { id: string }>(
  clips: readonly T[],
  state: LessonPathState,
): LessonPathNode<T>[] {
  const groups = lessonNodeParts(clips);
  const layout =
    state.practiceParts && state.practiceParts.length === groups.length
      ? state.practiceParts
      : null;
  const studyPartCount = groups.reduce((sum, group) => sum + group.length, 0);
  const practicePartCount = layout
    ? layout.reduce((sum, parts) => sum + parts.length, 0)
    : studyPartCount;
  const reviewed = new Set(state.reviewedClipIds);
  const completed = new Set(state.completedClipIds);
  const finishedKeys = new Set(state.practicePartKeys ?? []);
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const nodes: LessonPathNode<T>[] = [];
  let firstStudyPart = 1;
  let firstPracticePart = 1;
  groups.forEach((group, index) => {
    const groupClips = group.flat();
    const practiceParts = layout ? [...(layout[index] ?? [])] : null;
    for (const kind of ["study", "practice"] as const) {
      const finished = kind === "study" ? state.studyFinished : state.practiceFinished;
      const doneIds = kind === "study" ? reviewed : completed;
      const cut = kind === "practice" ? practiceParts : null;
      const parts = cut
        ? cut.map((part) =>
            part.clipIds.flatMap((id) => {
              const clip = byId.get(id);
              return clip ? [clip] : [];
            }),
          )
        : group;
      const partDone = cut
        ? cut.map(
            (part) =>
              finished ||
              finishedKeys.has(part.key) ||
              (part.clipIds.length > 0 && part.clipIds.every((id) => completed.has(id))),
          )
        : group.map((part) => finished || part.every((clip) => doneIds.has(clip.id)));
      const clipCount = groupClips.length;
      const clipsDone = finished
        ? clipCount
        : groupClips.filter((clip) => doneIds.has(clip.id)).length;
      const partsDone = partDone.filter(Boolean).length;
      nodes.push({
        kind,
        node: index + 1,
        nodeCount: groups.length,
        firstPart: kind === "study" ? firstStudyPart : firstPracticePart,
        lessonPartCount: kind === "study" ? studyPartCount : practicePartCount,
        parts,
        practiceParts: cut,
        partDone,
        partsDone,
        clipsDone,
        clipCount,
        done: partsDone >= parts.length,
      });
    }
    firstStudyPart += group.length;
    firstPracticePart += practiceParts ? practiceParts.length : group.length;
  });
  return nodes;
}

/** True when a node before this one on the trail is still unfinished. */
export function lessonPathNodeLocked<T extends { id: string }>(
  nodes: readonly LessonPathNode<T>[],
  kind: LessonNodeKind,
  node: number,
): boolean {
  const index = nodes.findIndex((entry) => entry.kind === kind && entry.node === node);
  if (index < 0) return true;
  return nodes.slice(0, index).some((entry) => !entry.done);
}

/** The node a link without a node number opens: the first unfinished one of that kind. */
export function currentLessonNode<T extends { id: string }>(
  nodes: readonly LessonPathNode<T>[],
  kind: LessonNodeKind,
): number {
  return nodes.find((entry) => entry.kind === kind && !entry.done)?.node ?? 1;
}

export type NodePart<T> = {
  /** Lesson-wide part number. */
  partNumber: number;
  /** Clips to play now. A practice part already partly completed keeps only the rest. */
  clips: T[];
  /** Every clip of the part. */
  partClips: T[];
};

/**
 * The first unfinished part of a node, or null when the node is done.
 * Study and practice cut from cards play the whole part. Practice without a
 * card layout skips clips completed before.
 */
export function nextNodePart<T extends { id: string }>(
  node: LessonPathNode<T>,
  doneIds: readonly string[],
): NodePart<T> | null {
  if (node.done) return null;
  const done = new Set(doneIds);
  const index = node.practiceParts
    ? node.partDone.indexOf(false)
    : node.parts.findIndex((part) => part.some((clip) => !done.has(clip.id)));
  if (index < 0) return null;
  const partClips = node.parts[index] ?? [];
  const skipDone = node.kind === "practice" && !node.practiceParts;
  return {
    partNumber: node.firstPart + index,
    clips: skipDone ? partClips.filter((clip) => !done.has(clip.id)) : partClips,
    partClips,
  };
}

/**
 * Trail id for one node. A Lektion with a single node keeps the ids it had
 * before nodes existed.
 */
export function lessonNodeActivityId(
  lessonId: string,
  kind: LessonNodeKind,
  node: number,
  nodeCount: number,
): string {
  const base = `${lessonId}-${kind === "study" ? "study" : "listening"}`;
  return nodeCount <= 1 ? base : `${base}-${node}`;
}

/** Kind and node number on a trail id, or null when the id is not a study or practice node. */
export function lessonNodeFromActivityId(
  id: string,
): { kind: LessonNodeKind; node: number } | null {
  const match = /-(study|listening)(?:-(\d+))?$/.exec(id);
  if (!match) return null;
  const node = match[2] ? Number(match[2]) : 1;
  if (!Number.isInteger(node) || node < 1) return null;
  return { kind: match[1] === "study" ? "study" : "practice", node };
}

export function isStudyActivityId(id: string): boolean {
  return lessonNodeFromActivityId(id)?.kind === "study";
}

/** Reads `?node=` from a study or practice link. Missing or invalid opens the current node. */
export function parseNodeParam(value: string | string[] | undefined): number | "current" {
  const raw = Array.isArray(value) ? value[0] : value;
  const node = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(node) && node >= 1 ? node : "current";
}

/** True when `order` is a permutation of the current catalog. */
export function sameClipOrderSet<T extends { id: string }>(
  clips: readonly T[],
  order: readonly string[] | undefined | null,
): boolean {
  if (!order || order.length !== clips.length || clips.length === 0) return false;
  const ids = new Set(clips.map((clip) => clip.id));
  if (ids.size !== clips.length) return false;
  const seen = new Set<string>();
  for (const id of order) {
    if (!ids.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return seen.size === clips.length;
}

export function clipsInStoredOrder<T extends { id: string }>(
  clips: readonly T[],
  order: readonly string[],
): T[] {
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  return order.flatMap((id) => {
    const clip = byId.get(id);
    return clip ? [clip] : [];
  });
}

/**
 * Pull the clip at `index` out and place it again later in the queue.
 * The cursor stays put, so the next clip slides into the current slot.
 * A clip with nothing after it stays where it is.
 */
export function requeueMissedClip<T>(
  clips: readonly T[],
  index: number,
  random: () => number = Math.random,
): T[] {
  if (index < 0 || index >= clips.length) return [...clips];
  const missed = clips[index] as T;
  const next = [...clips.slice(0, index), ...clips.slice(index + 1)];
  const earliest = Math.min(index + 1, next.length);
  const latest = next.length;
  const start = Math.min(earliest, latest);
  const span = latest - start + 1;
  const offset = Math.min(span - 1, Math.max(0, Math.floor(random() * span)));
  next.splice(start + offset, 0, missed);
  return next;
}

/** Index of the first part that still has an unfinished clip, or -1. */
export function firstIncompletePartIndex<T extends { id: string }>(
  parts: readonly (readonly T[])[],
  completedIds: readonly string[],
): number {
  const done = new Set(completedIds);
  return parts.findIndex((part) => part.some((clip) => !done.has(clip.id)));
}

/** Finished parts at the start of the run. A partial part does not count. */
export function completedPartCount<T extends { id: string }>(
  parts: readonly (readonly T[])[],
  completedIds: readonly string[],
): number {
  const index = firstIncompletePartIndex(parts, completedIds);
  return index === -1 ? parts.length : index;
}

/** Completed ids that still exist in the current catalog. */
export function catalogCompletedCount<T extends { id: string }>(
  clips: readonly T[],
  completedClipIds: readonly string[],
): number {
  const catalog = new Set(clips.map((clip) => clip.id));
  return completedClipIds.filter((id) => catalog.has(id)).length;
}

/** Progress summary for a single Ausbildung slug. */
export function toBerufProgress(
  progress: StoredProgress,
  berufSlug: string,
  totalClips: number,
): BerufProgressSummary {
  const entry = progress.interview[berufSlug] ?? {
    currentClipIndex: 0,
    completedClipIds: [],
  };
  const safeTotal = Math.max(0, totalClips);
  const completedCount = entry.completedClipIds.length;
  const percent =
    safeTotal === 0
      ? 0
      : Math.min(100, Math.round((completedCount / safeTotal) * 100));

  return {
    berufSlug,
    href: `/interview/${berufSlug}`,
    currentClipIndex: completedCount,
    completedCount,
    totalClips: safeTotal,
    percent,
  };
}

/**
 * Pick the beruf to surface as "continue learning".
 * Prefers an in-progress (incomplete) track with the most completions;
 * otherwise the furthest along; otherwise the first available slug.
 */
export function toContinueLearning(
  progress: StoredProgress,
  totalsBySlug: Record<string, number> = {},
): ContinueLearning {
  const slugs = Object.keys(totalsBySlug);
  const fallbackSlug = slugs[0] ?? CONTINUE_BERUF_SLUG;
  const candidates = (slugs.length > 0 ? slugs : [CONTINUE_BERUF_SLUG]).map(
    (slug) => toBerufProgress(progress, slug, totalsBySlug[slug] ?? 0),
  );

  const inProgress = candidates
    .filter((c) => c.completedCount > 0 && c.percent < 100)
    .sort((a, b) => b.completedCount - a.completedCount);
  if (inProgress[0]) return inProgress[0];

  const started = candidates
    .filter((c) => c.completedCount > 0)
    .sort((a, b) => b.completedCount - a.completedCount);
  if (started[0]) return started[0];

  return (
    candidates[0] ??
    toBerufProgress(progress, fallbackSlug, totalsBySlug[fallbackSlug] ?? 0)
  );
}

function hasChapterContent(chapter: ContinueLevelCatalogChapter): boolean {
  return chapter.clipCount > 0 || chapter.videoIds.length > 0 || Boolean(chapter.hasGrammar);
}

function hasLearnActivity(entry: LearnProgress | undefined): boolean {
  if (!entry) return false;
  return Boolean(
    entry.completedAt ||
      entry.studyCompletedAt ||
      entry.runCount > 0 ||
      entry.studyRunCount > 0 ||
      entry.completedClipIds.length > 0 ||
      entry.runCompletedClipIds.length > 0 ||
      (entry.runClipOrder?.length ?? 0) > 0 ||
      entry.reviewedClipIds.length > 0 ||
      (entry.practicePartKeys?.length ?? 0) > 0 ||
      (entry.grammarPartKeys?.length ?? 0) > 0 ||
      entry.currentClipIndex > 0,
  );
}

function isChapterComplete(
  progress: StoredProgress,
  levelSlug: string,
  chapter: ContinueLevelCatalogChapter,
): boolean {
  if (chapter.clipCount > 0 || chapter.hasGrammar) {
    return isLearnChapterCompleted(progress, chapter.progressKey ?? chapter.slug);
  }
  if (chapter.videoIds.length === 0) return false;
  return chapter.videoIds.every((videoId) => {
    const key = lessonVideoProgressKey(levelSlug, chapter.slug, videoId);
    return lessonVideoStatus(progress.videos[key]) === "watched";
  });
}

function isChapterStarted(
  progress: StoredProgress,
  levelSlug: string,
  chapter: ContinueLevelCatalogChapter,
): boolean {
  if (!hasChapterContent(chapter)) return false;
  const videoStarted = chapter.videoIds.some((videoId) => {
    const key = lessonVideoProgressKey(levelSlug, chapter.slug, videoId);
    return lessonVideoStatus(progress.videos[key]) !== "not-started";
  });
  if (videoStarted) return true;
  return (
    (chapter.clipCount > 0 || Boolean(chapter.hasGrammar)) &&
    hasLearnActivity(progress.learn[chapter.progressKey ?? chapter.slug])
  );
}

function isLevelStarted(
  progress: StoredProgress,
  level: ContinueLevelCatalogEntry,
): boolean {
  return level.chapters.some((chapter) =>
    isChapterStarted(progress, level.slug, chapter),
  );
}

/** Level slug at the front of a visit lesson key (`a1-1/lektion-1`), when it is open. */
function levelSlugFromVisitLesson(
  lessonKey: string,
  openSlugs: ReadonlySet<string>,
): string | null {
  const level = lessonKey.split("/")[0];
  return level && openSlugs.has(level) ? level : null;
}

/**
 * Level named latest in the newest visit that still names an open level.
 * Visit lessons are appended as the learner opens them, so the last matching
 * key in that visit is the last level they opened.
 */
function lastOpenedLevelSlug(
  progress: StoredProgress,
  openSlugs: ReadonlySet<string>,
): string | null {
  const visits = [...(progress.visits ?? [])].sort((left, right) =>
    left.endedAt < right.endedAt ? 1 : left.endedAt > right.endedAt ? -1 : 0,
  );
  for (const visit of visits) {
    for (let index = visit.lessons.length - 1; index >= 0; index -= 1) {
      const level = levelSlugFromVisitLesson(visit.lessons[index] ?? "", openSlugs);
      if (level) return level;
    }
  }
  return null;
}

/**
 * CEFR level to open when the learner hits Học.
 * The level they opened most recently and can still open. The path then
 * focuses the first unfinished node that is not a video. With no visit,
 * the highest catalog level they have started (a finished level still
 * counts), then the earliest unlocked level. Null when none of the
 * unlocked slugs are in the catalog.
 */
export function landingLevelSlug(
  progress: StoredProgress,
  catalog: readonly ContinueLevelCatalogEntry[],
  unlockedSlugs: readonly string[],
): string | null {
  const allowed = new Set(unlockedSlugs);
  const open = catalog.filter((level) => allowed.has(level.slug));
  const openSlugs = new Set(open.map((level) => level.slug));
  const lastOpened = lastOpenedLevelSlug(progress, openSlugs);
  if (lastOpened) return lastOpened;
  const started = [...open].reverse().find((level) => isLevelStarted(progress, level));
  return started?.slug ?? open[0]?.slug ?? null;
}

function interviewCourseStarted(progress: StoredProgress, slug: string): boolean {
  const entry = progress.interview[slug];
  if (!entry) return false;
  return (
    entry.currentClipIndex > 0 ||
    entry.completedClipIds.length > 0 ||
    Boolean(entry.completedAt)
  );
}

/**
 * Interview job to open when the learner has no CEFR course.
 * The last catalog job they have started, otherwise the first one.
 */
export function landingInterviewSlug(
  progress: StoredProgress,
  slugs: readonly string[],
): string | null {
  const started = [...slugs].reverse().find((slug) => interviewCourseStarted(progress, slug));
  return started ?? slugs[0] ?? null;
}

/**
 * Resume target on Home: the first unfinished Lektion of the latest CEFR
 * level the student has actually started. Returns null when nothing is in
 * progress (so Home does not fall back to Ausbildung).
 */
export function toContinueLevelLearning(
  progress: StoredProgress,
  catalog: readonly ContinueLevelCatalogEntry[],
): ContinueLevelLearning | null {
  const latestStarted = [...catalog]
    .reverse()
    .find((level) => isLevelStarted(progress, level));
  if (!latestStarted) return null;

  const contentChapters = latestStarted.chapters.filter(hasChapterContent);
  if (contentChapters.length === 0) return null;

  const completedChapters = contentChapters.filter((chapter) =>
    isChapterComplete(progress, latestStarted.slug, chapter),
  ).length;
  const resumeIndex = contentChapters.findIndex(
    (chapter) => !isChapterComplete(progress, latestStarted.slug, chapter),
  );
  if (resumeIndex < 0) return null;

  const chapter = contentChapters[resumeIndex];
  if (!chapter) return null;

  const percent =
    contentChapters.length === 0
      ? 0
      : Math.min(
          100,
          Math.round((completedChapters / contentChapters.length) * 100),
        );

  return {
    levelSlug: latestStarted.slug,
    levelLabel: latestStarted.level,
    chapterSlug: chapter.slug,
    chapterLabel: chapter.label,
    href: `/learn/${latestStarted.slug}/${chapter.slug}`,
    currentChapterIndex: resumeIndex,
    totalChapters: contentChapters.length,
    completedChapters,
    percent,
  };
}

/** Local progress for one signed-in user. Never the shared legacy key. */
export function progressStorageKey(userId: string): string {
  return `${STORAGE_KEY}:${encodeURIComponent(userId)}`;
}

/**
 * A sign-in newer than this does not merge the device cache into the cloud.
 * The previous account's browser cache must not be uploaded as this account.
 */
export const FRESH_SIGN_IN_MS = 15 * 60 * 1000;

/** Cloud wins for a new sign-in. An older session may merge its own device cache. */
export function shouldReplaceLocalWithCloud(
  authAtSeconds: number | undefined,
  nowMs = Date.now(),
): boolean {
  if (typeof authAtSeconds !== "number" || !Number.isFinite(authAtSeconds)) {
    return true;
  }
  return nowMs - authAtSeconds * 1000 < FRESH_SIGN_IN_MS;
}

export const SIGN_IN_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
export const SIGN_IN_KEEP_COUNT = 120;

/** Set before Google sign-in and before each progress sync, then read on the server. */
export const SIGN_IN_DEVICE_COOKIE = "nanu-signin-device";

export type SignInDevice = "mobile" | "tablet" | "desktop";

export type SignInRecord = {
  at: string;
  device: SignInDevice | null;
  browser: string | null;
  location: string | null;
};

export type SignInContext = {
  device: SignInDevice | null;
  browser: string | null;
  location: string | null;
};

const SIGN_IN_DEVICES = new Set<SignInDevice>(["mobile", "tablet", "desktop"]);

export function signInDeviceLabel(device: SignInDevice): string {
  if (device === "mobile") return "Mobile";
  if (device === "tablet") return "Tablet";
  return "Desktop";
}

/** One line for the admin sign-in list. Null when this login predates the extra fields. */
export function signInSummary(entry: SignInRecord): string | null {
  const parts = [
    entry.device ? signInDeviceLabel(entry.device) : null,
    entry.browser,
    entry.location,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function signInDeviceCookie(device: SignInDevice, secure = false): string {
  const base = `${SIGN_IN_DEVICE_COOKIE}=${device}; Path=/; Max-Age=600; SameSite=Lax`;
  return secure ? `${base}; Secure` : base;
}

export function parseSignInDevice(value: string | null | undefined): SignInDevice | null {
  const device = value?.trim().toLowerCase();
  if (device === "mobile" || device === "tablet" || device === "desktop") return device;
  return null;
}

/**
 * Phone, tablet, or desktop from the browser that started sign-in.
 * iPadOS reports a desktop User-Agent, so a touch-point count from the
 * account page is what marks that iPad as a tablet.
 */
export function classifySignInDevice(input: {
  userAgent?: string | null;
  maxTouchPoints?: number | null;
  mobileClientHint?: boolean | null;
}): SignInDevice | null {
  const ua = input.userAgent?.trim() ?? "";
  const touch = input.maxTouchPoints ?? 0;
  if (!ua && input.mobileClientHint == null && touch <= 1) return null;
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return "tablet";
  if (touch > 1 && /Macintosh/i.test(ua)) return "tablet";
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return "tablet";
  if (input.mobileClientHint === true) return "mobile";
  if (/Mobi|iPhone|iPod|Windows Phone|BlackBerry/i.test(ua)) return "mobile";
  if (/Android/i.test(ua)) return "mobile";
  if (!ua) return input.mobileClientHint === false ? "desktop" : null;
  return "desktop";
}

/** A short browser name. Empty when the User-Agent is missing. */
export function browserFromUserAgent(userAgent: string | null | undefined): string | null {
  const ua = userAgent?.trim() ?? "";
  if (!ua) return null;
  if (/Edg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/CriOS\/|Chrome\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "Other";
}

export function deviceFromCookieHeader(cookieHeader: string | null | undefined): SignInDevice | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== SIGN_IN_DEVICE_COOKIE) continue;
    const raw = part.slice(separator + 1).trim();
    try {
      return parseSignInDevice(decodeURIComponent(raw));
    } catch {
      return parseSignInDevice(raw);
    }
  }
  return null;
}

type HeaderReader = { get(name: string): string | null };

function cleanSignInText(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  let text = value.trim();
  try {
    text = decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    text = value.trim();
  }
  text = text.replace(/[\u0000-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.slice(0, max);
}

/** City and country from the hosting platform's request headers. Not a street address. */
export function locationFromHeaders(headerList: HeaderReader): string | null {
  const city = cleanSignInText(headerList.get("x-vercel-ip-city"), 60);
  const country = cleanSignInText(headerList.get("x-vercel-ip-country"), 2)?.toUpperCase() ?? null;
  const countryCode = country && /^[A-Z]{2}$/.test(country) ? country : null;
  if (city && countryCode) return `${city}, ${countryCode}`;
  if (city) return city;
  return countryCode;
}

export function signInContextFromHeaders(headerList: HeaderReader): SignInContext {
  const userAgent = headerList.get("user-agent");
  const hinted = deviceFromCookieHeader(headerList.get("cookie"));
  const mobileHint = headerList.get("sec-ch-ua-mobile");
  const mobileClientHint = mobileHint === "?1" ? true : mobileHint === "?0" ? false : null;
  return {
    device:
      hinted ??
      classifySignInDevice({
        userAgent,
        mobileClientHint,
      }),
    browser: browserFromUserAgent(userAgent),
    location: locationFromHeaders(headerList),
  };
}

function signInInstant(value: string, cutoff: number): string | null {
  const time = Date.parse(value);
  if (Number.isNaN(time) || time < cutoff) return null;
  return new Date(time).toISOString();
}

function signInRecordFromUnknown(value: unknown, cutoff: number): SignInRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.at !== "string") return null;
  const at = signInInstant(row.at, cutoff);
  if (!at) return null;
  const device =
    typeof row.device === "string" && SIGN_IN_DEVICES.has(row.device as SignInDevice)
      ? (row.device as SignInDevice)
      : null;
  const browser = cleanSignInText(typeof row.browser === "string" ? row.browser : null, 40);
  const location = cleanSignInText(typeof row.location === "string" ? row.location : null, 80);
  return { at, device, browser, location };
}

function signInStamps(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  if (!trimmed || trimmed === "{}") return [];
  const inner =
    trimmed.startsWith("{") && trimmed.endsWith("}") ? trimmed.slice(1, -1) : trimmed;
  if (!inner) return [];
  return inner.split(",").map((item) => item.trim().replace(/^"|"$/g, ""));
}

/**
 * Google sign-ins from the last 90 days, oldest first.
 * Timestamp-only rows stay in the list with empty device, browser, and location.
 * A structured row with the same instant replaces that placeholder.
 */
export function readSignInRecords(
  log: unknown,
  stamps: unknown,
  now = Date.now(),
): SignInRecord[] {
  const cutoff = now - SIGN_IN_KEEP_MS;
  const byAt = new Map<string, SignInRecord>();
  for (const stamp of signInStamps(stamps)) {
    const at = signInInstant(stamp, cutoff);
    if (!at || byAt.has(at)) continue;
    byAt.set(at, { at, device: null, browser: null, location: null });
  }
  const entries = Array.isArray(log) ? log : [];
  for (const item of entries) {
    const record = signInRecordFromUnknown(item, cutoff);
    if (record) byAt.set(record.at, record);
  }
  return [...byAt.values()]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-SIGN_IN_KEEP_COUNT);
}

export function trimSignInStamps(values: readonly string[], now = Date.now()): string[] {
  return readSignInRecords(null, values, now).map((entry) => entry.at);
}

/** Structured log only. Older timestamp-only sign-ins stay on `sign_ins`. */
export function nextSignInLog(
  existing: unknown,
  entry: SignInRecord,
  now = Date.now(),
): SignInRecord[] {
  const prior = Array.isArray(existing) ? existing : [];
  return readSignInRecords([...prior, entry], [], now);
}

export type AppUseRecord = SignInRecord & {
  /** Last time this visit was still open. A later request inside the idle gap updates this. */
  seenAt: string;
};

/** One row per visit. Refresh `seenAt` while they keep using the app, instead of adding a row. */
export const APP_USE_REFRESH_MS = 5 * 60 * 1000;
export const APP_USE_KEEP_COUNT = 300;

function appUseFromUnknown(value: unknown, cutoff: number): AppUseRecord | null {
  const base = signInRecordFromUnknown(value, cutoff);
  if (!base || !value || typeof value !== "object") return null;
  const raw = (value as Record<string, unknown>).seenAt;
  const seenAt = typeof raw === "string" ? signInInstant(raw, 0) : null;
  return { ...base, seenAt: seenAt ?? base.at };
}

function sameAppUseContext(a: SignInRecord, b: SignInRecord): boolean {
  return a.device === b.device && a.browser === b.browser && a.location === b.location;
}

/** App opens from the last 90 days, oldest first. Not Google sign-ins. */
export function readAppUseRecords(log: unknown, now = Date.now()): AppUseRecord[] {
  const cutoff = now - SIGN_IN_KEEP_MS;
  if (!Array.isArray(log)) return [];
  const records: AppUseRecord[] = [];
  for (const item of log) {
    const record = appUseFromUnknown(item, cutoff);
    if (record) records.push(record);
  }
  return records.sort((a, b) => a.at.localeCompare(b.at)).slice(-APP_USE_KEEP_COUNT);
}

/**
 * Continue the latest visit when the device, browser, and city match and they
 * were here within the last 15 minutes. Otherwise start a new visit.
 */
export function nextAppUseLog(
  existing: unknown,
  entry: SignInRecord,
  now = Date.now(),
): { records: AppUseRecord[]; changed: boolean } {
  const records = readAppUseRecords(existing, now);
  const incoming: AppUseRecord = { ...entry, seenAt: entry.at };
  const last = records[records.length - 1];
  if (last && sameAppUseContext(last, incoming)) {
    const seenMs = Date.parse(last.seenAt);
    if (!Number.isNaN(seenMs) && now - seenMs < VISIT_IDLE_MS) {
      if (now - seenMs < APP_USE_REFRESH_MS) return { records, changed: false };
      const refreshed = records.slice(0, -1);
      refreshed.push({ ...last, seenAt: incoming.at });
      return { records: refreshed, changed: true };
    }
  }
  return {
    records: [...records, incoming].slice(-APP_USE_KEEP_COUNT),
    changed: true,
  };
}

/** Chapter completion timestamps. A copied account keeps the original stamps. */
export function completedChapterStamps(progress: StoredProgress): string[] {
  const stamps: string[] = [];
  for (const [slug, entry] of Object.entries(progress.learn)) {
    if (!entry) continue;
    if (entry.completedAt) stamps.push(`learn:${slug}:${entry.completedAt}`);
    if (entry.studyCompletedAt) stamps.push(`study:${slug}:${entry.studyCompletedAt}`);
  }
  stamps.sort();
  return stamps;
}

/** True when `incoming` still contains every completion stamp from `other`. */
export function containsAccountStamps(
  incoming: StoredProgress,
  other: StoredProgress,
): boolean {
  const source = completedChapterStamps(other);
  if (source.length === 0) return false;
  const stamps = new Set(completedChapterStamps(incoming));
  return source.every((stamp) => stamps.has(stamp));
}

function storageKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

function removeKeys(storage: Storage, keys: readonly string[]): void {
  for (const key of keys) storage.removeItem(key);
}

function removeLegacyBerufKeys(storage: Storage): void {
  removeKeys(
    storage,
    storageKeys(storage).filter((key) => key.startsWith(LEGACY_PROGRESS_PREFIX)),
  );
}

/**
 * Read progress stored for `userId` only.
 * The old shared key is deleted and never copied, so the next account on this
 * browser cannot inherit it. Cloud sync restores a returning account.
 */
export function bindStoredProgress(
  storage: Storage,
  userId: string,
): StoredProgress {
  const scopedRaw = storage.getItem(progressStorageKey(userId));
  if (storage.getItem(STORAGE_KEY) != null) storage.removeItem(STORAGE_KEY);
  removeLegacyBerufKeys(storage);
  return parseProgress(scopedRaw);
}

/** Remove every locally cached progress key, including per-user and legacy ones. */
export function clearStoredProgress(storage: Storage): void {
  removeKeys(
    storage,
    storageKeys(storage).filter(
      (key) =>
        key === STORAGE_KEY ||
        key.startsWith(`${STORAGE_KEY}:`) ||
        key.startsWith(LEGACY_PROGRESS_PREFIX),
    ),
  );
}

/** Pull legacy per-beruf keys into the unified store once. */
export function migrateLegacyProgress(
  progress: StoredProgress,
  readItem: (key: string) => string | null,
  removeItem: (key: string) => void,
): StoredProgress {
  if (typeof window === "undefined") return progress;

  let next = progress;
  const keysToRemove: string[] = [];

  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key?.startsWith(LEGACY_PROGRESS_PREFIX)) continue;
    const slug = key.slice(LEGACY_PROGRESS_PREFIX.length);
    if (!slug) continue;
    try {
      const raw = readItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      const ids = parsed.filter((id): id is string => typeof id === "string");
      if (ids.length === 0) {
        keysToRemove.push(key);
        continue;
      }
      const existing = next.interview[slug] ?? {
        currentClipIndex: 0,
        completedClipIds: [],
      };
      next = {
        ...next,
        interview: {
          ...next.interview,
          [slug]: {
            currentClipIndex: Math.max(
              existing.currentClipIndex,
              ids.length,
            ),
            completedClipIds: Array.from(
              new Set([...existing.completedClipIds, ...ids]),
            ),
          },
        },
      };
      keysToRemove.push(key);
    } catch {
      // ignore corrupt legacy entries
    }
  }

  for (const key of keysToRemove) {
    removeItem(key);
  }

  return next;
}
