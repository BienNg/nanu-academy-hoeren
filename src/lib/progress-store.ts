import { createHmac, timingSafeEqual } from "node:crypto";
import { cache } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  ListeningSchemaError,
  adminListeningRunFromRow,
  isListeningSchemaMissing,
  clipOutcomeTotalFromRow,
  storedListeningRunFromRow,
  type AdminListeningRunRecord,
  type ClipOutcomeTotal,
  type ClipStatsRead,
  type ListeningReadStatus,
  type ListeningRunInput,
  type StoredListeningRun,
  type StudentRunsPage,
} from "@/lib/listening-runs";
import { ADMIN_EMAILS } from "@/lib/admins";
import {
  googleProfileImage,
  isGrammarWorldSchemaMissing,
  isStudyXpSchemaMissing,
  isXpSchemaMissing,
  parseDisplayName,
} from "@/lib/xp";
import {
  isJumpRunsSchemaMissing,
  isJumpXpSchemaMissing,
  storedJumpRunFromRow,
  type JumpRun,
  type JumpRunOutcome,
  type StoredJumpRun,
  type StudentJumpRunsPage,
} from "@/lib/lesson-jump";
import chaptersFile from "@/data/chapters.json";
import workplacesFile from "@/data/living/workplaces.json";
import { parseLivingWorkplaces, workplaceFromAccessSlug } from "@/lib/living-content";
import {
  DEFAULT_PROGRESS,
  completedChapterStamps,
  containsAccountStamps,
  levelAccessAfterPreUnlock,
  nextAppUseLog,
  nextSignInLog,
  normalizeGrantEmail,
  normalizeProgress,
  readAppUseRecords,
  readSignInRecords,
  trimSignInStamps,
  type AppUseRecord,
  type SignInContext,
  type SignInRecord,
  type StoredProgress,
} from "@/lib/progress";
import {
  extendedTrialEnd,
  trialDaysLeft,
  trialEndAfter,
  trialState,
  type TrialState,
  type TrialView,
} from "@/lib/trial";
import {
  uiClickCutoffIso,
  uiClickGroupCounts,
  uiClickGroupFromRow,
  type UiClickCount,
  type UiClickGroup,
} from "@/lib/ui-clicks";

const TABLE = "user_progress";
const PENDING_ACCESS_TABLE = "pending_level_access";
const JUMP_XP_TABLE = "lesson_jump_awards";
const JUMP_RUNS_TABLE = "lesson_jump_runs";
const RUNS_TABLE = "listening_runs";
const CLICKS_TABLE = "ui_clicks";
const CLIPS_TABLE = "clip_results";
const XP_TABLE = "xp_awards";
const TOTALS_RPC = "clip_outcome_totals";
const STUDENT_RUN_PAGE = 25;

/**
 * Reserved `level_access` entry for "Luyện phỏng vấn theo nghề".
 * It is not a CEFR slug. Absent means the Home section stays hidden.
 */
export const INTERVIEW_ACCESS_SLUG = "interview";

export function hasInterviewAccess(slugs: readonly string[]): boolean {
  return slugs.includes(INTERVIEW_ACCESS_SLUG);
}

/** CEFR slugs only: drops the interview and Leben-in-Deutschland flags. */
export function withoutReservedAccess(slugs: readonly string[]): string[] {
  return slugs.filter(
    (slug) => slug !== INTERVIEW_ACCESS_SLUG && workplaceFromAccessSlug(slug) === null,
  );
}

/** Workplace slugs granted through reserved `living-<workplace>` entries. */
export function livingAccessFrom(slugs: readonly string[]): string[] {
  return slugs.flatMap((slug) => {
    const workplace = workplaceFromAccessSlug(slug);
    return workplace ? [workplace] : [];
  });
}

export { levelAccessAfterPreUnlock, normalizeGrantEmail };

/** ILIKE pattern that matches this email and nothing wider. */
function exactEmailIlike(email: string): string {
  return email.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/** Vercel Marketplace may inject NEXT_PUBLIC_SUPABASE_URL; either works server-side. */
function supabaseUrl(): string | undefined {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
}

/** Prefer service_role; accept newer secret key name if Vercel/Supabase injects it. */
function supabaseServiceKey(): string | undefined {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY
  );
}

let adminClient: { url: string; key: string; client: SupabaseClient } | null = null;

/** One stateless service-role client per server instance, reused across requests. */
export function getSupabaseAdmin(): SupabaseClient | null {
  const url = supabaseUrl();
  const key = supabaseServiceKey();
  if (!url || !key) return null;
  if (adminClient && adminClient.url === url && adminClient.key === key) {
    return adminClient.client;
  }
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  adminClient = { url, key, client };
  return client;
}

export function isProgressStoreConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseServiceKey());
}

export async function getCloudProgress(
  userId: string,
): Promise<StoredProgress> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return structuredClone(DEFAULT_PROGRESS);

  const { data, error } = await supabase
    .from(TABLE)
    .select("data")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("Supabase getCloudProgress", error.message);
    return structuredClone(DEFAULT_PROGRESS);
  }
  if (!data?.data) return structuredClone(DEFAULT_PROGRESS);
  return normalizeProgress(data.data as Partial<StoredProgress>);
}

/** One student's document, sign-ins, and app uses. Admin detail panel only. */
export async function getAdminStudentDetail(userId: string): Promise<{
  progress: StoredProgress;
  signIns: SignInRecord[];
  appUses: AppUseRecord[];
} | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return null;

  const columnSets = [
    "data, sign_in_log, sign_ins, app_uses",
    "data, sign_in_log, sign_ins",
    "data, sign_ins",
    "data",
  ];
  let lastError = "";
  for (const columns of columnSets) {
    const { data, error } = await supabase
      .from(TABLE)
      .select(columns)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      lastError = error.message;
      continue;
    }
    if (!data) return null;
    const row = data as {
      data?: unknown;
      sign_in_log?: unknown;
      sign_ins?: unknown;
      app_uses?: unknown;
    };
    return {
      progress: normalizeProgress(row.data as Partial<StoredProgress>),
      signIns: readSignIns(row.sign_in_log, row.sign_ins),
      appUses: readAppUseRecords(row.app_uses),
    };
  }
  if (lastError) console.error("Supabase getAdminStudentDetail", lastError);
  return null;
}

export type UserProfileTouch = {
  email?: string | null;
  name?: string | null;
  /** Google profile photo. Anything else is ignored. */
  image?: string | null;
};

function isMissingImageColumn(message: string): boolean {
  return /image/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function isMissingNameCustomColumn(message: string): boolean {
  return /name_custom/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function isMissingSignInLogColumn(message: string): boolean {
  return /sign_in_log/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function isMissingAppUsesColumn(message: string): boolean {
  return /app_uses/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

let loggedMissingImageColumn = false;
let imageColumnRetryAt = 0;
let loggedMissingNameCustomColumn = false;
let nameCustomColumnMissing = false;
let loggedMissingSignInLogColumn = false;
let signInLogColumnRetryAt = 0;
let loggedMissingAppUsesColumn = false;
let appUsesColumnRetryAt = 0;

function appUseWritesPaused(): boolean {
  return Date.now() < appUsesColumnRetryAt;
}

function noteMissingAppUsesColumn(message: string): void {
  appUsesColumnRetryAt = Date.now() + 60_000;
  if (loggedMissingAppUsesColumn) return;
  loggedMissingAppUsesColumn = true;
  console.error(
    "user_progress.app_uses is missing. Re-run supabase/user_progress.sql.",
    message,
  );
}

function signInLogWritesPaused(): boolean {
  return Date.now() < signInLogColumnRetryAt;
}

function noteMissingSignInLogColumn(message: string): void {
  signInLogColumnRetryAt = Date.now() + 60_000;
  if (loggedMissingSignInLogColumn) return;
  loggedMissingSignInLogColumn = true;
  console.error(
    "user_progress.sign_in_log is missing. Re-run supabase/user_progress.sql.",
    message,
  );
}

function imageWritesPaused(): boolean {
  return Date.now() < imageColumnRetryAt;
}

function noteMissingImageColumn(message: string): void {
  imageColumnRetryAt = Date.now() + 60_000;
  if (loggedMissingImageColumn) return;
  loggedMissingImageColumn = true;
  console.error(
    "user_progress.image is missing. Re-run supabase/user_progress.sql.",
    message,
  );
}

function noteMissingNameCustomColumn(message: string): void {
  nameCustomColumnMissing = true;
  if (loggedMissingNameCustomColumn) return;
  loggedMissingNameCustomColumn = true;
  console.error(
    "user_progress.name_custom is missing. Re-run supabase/user_progress.sql so a chosen name survives the next Google sign-in.",
    message,
  );
}

/**
 * An account with no lesson progress must not take on another account's
 * history. Returns the existing document when the upload is a copy.
 * A detection failure allows the write so a learner is not blocked.
 */
export async function rejectCopiedInitialProgress(
  userId: string,
  incoming: StoredProgress,
  knownOwn?: StoredProgress,
): Promise<StoredProgress | null> {
  const incomingStamps = completedChapterStamps(incoming);
  if (incomingStamps.length === 0) return null;

  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  let ownProgress: StoredProgress;
  if (knownOwn) {
    ownProgress = knownOwn;
  } else {
    const { data: own, error: ownError } = await supabase
      .from(TABLE)
      .select("data")
      .eq("user_id", userId)
      .maybeSingle();
    if (ownError) {
      console.error("Supabase rejectCopiedInitialProgress", ownError.message);
      return null;
    }
    ownProgress = normalizeProgress(asProgressData(own?.data));
  }
  const ownStamps = new Set(completedChapterStamps(ownProgress));
  if (incomingStamps.every((stamp) => ownStamps.has(stamp))) return null;

  // Completion stamps live only under `learn`, so skip the rest of each
  // document (visits, videos, activity) to keep this scan's egress small.
  const { data: others, error } = await supabase
    .from(TABLE)
    .select("user_id, learn:data->learn")
    .neq("user_id", userId);
  if (error || !others) {
    if (error) console.error("Supabase rejectCopiedInitialProgress", error.message);
    return null;
  }

  const copied = others.some((row) => {
    const record = row as { user_id?: string; learn?: unknown };
    if (!record.user_id || record.user_id === userId) return false;
    return containsAccountStamps(
      incoming,
      normalizeProgress({ learn: record.learn as StoredProgress["learn"] }),
    );
  });
  if (!copied) return null;
  return ownProgress;
}

function asProgressData(value: unknown): Partial<StoredProgress> | null {
  if (!value || typeof value !== "object") return null;
  return value as Partial<StoredProgress>;
}

export async function setCloudProgress(
  userId: string,
  progress: StoredProgress,
  profile: UserProfileTouch = {},
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Progress store is not configured");
  }

  const payload = normalizeProgress(progress);
  const now = new Date().toISOString();
  // last_login_at here is last seen (a progress write), not a Google sign-in.
  const image = imageWritesPaused() ? null : googleProfileImage(profile.image);
  const touch = await readProfileTouch(supabase, userId);
  const keepChosenName = touch !== "error" && touch.nameCustom;
  const withIdentity = {
    user_id: userId,
    data: payload,
    updated_at: now,
    last_login_at: now,
    ...(profile.email !== undefined ? { email: profile.email } : {}),
    ...(profile.name !== undefined && !keepChosenName ? { name: profile.name } : {}),
    ...(image ? { image } : {}),
  };

  const { error } = await supabase
    .from(TABLE)
    .upsert(withIdentity, { onConflict: "user_id" });

  if (!error) return;

  if (image && isMissingImageColumn(error.message)) {
    noteMissingImageColumn(error.message);
    const { image: _image, ...withoutImage } = withIdentity;
    const { error: retryError } = await supabase
      .from(TABLE)
      .upsert(withoutImage, { onConflict: "user_id" });
    if (!retryError) return;
  }

  const { error: fallbackError } = await supabase.from(TABLE).upsert(
    {
      user_id: userId,
      data: payload,
      updated_at: now,
    },
    { onConflict: "user_id" },
  );

  if (fallbackError) {
    throw new Error(`Supabase setCloudProgress: ${fallbackError.message}`);
  }
}

export type LearnerProgressRow = {
  progress: StoredProgress;
  appUses: unknown;
  nameCustom: boolean;
  exists: boolean;
};

/**
 * The progress document, visit log, and chosen-name flag in one read.
 * Null when the store is down, so the caller can still save the old way.
 */
export async function readLearnerProgressRow(userId: string): Promise<LearnerProgressRow | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return null;

  let includeUses = !appUseWritesPaused();
  let includeName = !nameCustomColumnMissing;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const columns = ["data"];
    if (includeUses) columns.push("app_uses");
    if (includeName) columns.push("name_custom");
    const { data, error } = await supabase
      .from(TABLE)
      .select(columns.join(", "))
      .eq("user_id", userId)
      .maybeSingle();
    if (!error) {
      const row = data as { data?: unknown; app_uses?: unknown; name_custom?: unknown } | null;
      return {
        progress: normalizeProgress(asProgressData(row?.data)),
        appUses: row?.app_uses,
        nameCustom: row?.name_custom === true,
        exists: Boolean(row),
      };
    }
    if (includeUses && isMissingAppUsesColumn(error.message)) {
      noteMissingAppUsesColumn(error.message);
      includeUses = false;
      continue;
    }
    if (includeName && isMissingNameCustomColumn(error.message)) {
      noteMissingNameCustomColumn(error.message);
      includeName = false;
      continue;
    }
    console.error("Supabase readLearnerProgressRow", error.message);
    return null;
  }
  return null;
}

function learnerIdentityPatch(
  profile: UserProfileTouch,
  nameCustom: boolean,
  now: string,
): {
  last_login_at: string;
  email?: string | null;
  name?: string | null;
  image?: string;
} {
  const image = imageWritesPaused() ? null : googleProfileImage(profile.image);
  const patch: {
    last_login_at: string;
    email?: string | null;
    name?: string | null;
    image?: string;
  } = { last_login_at: now };
  if (profile.email !== undefined) patch.email = profile.email;
  if (profile.name !== undefined && !nameCustom) patch.name = profile.name;
  if (image) patch.image = image;
  return patch;
}

function learnerVisitPatch(
  existing: unknown,
  context: SignInContext | null,
  at: Date,
): { app_uses: AppUseRecord[] } | null {
  if (!context || appUseWritesPaused()) return null;
  const next = nextAppUseLog(
    existing,
    {
      at: at.toISOString(),
      device: context.device,
      browser: context.browser,
      location: context.location,
    },
    at.getTime(),
  );
  if (!next.changed) return null;
  return { app_uses: next.records };
}

/**
 * Last-seen and the visit, without rewriting the progress document.
 * One write. A missing visit column is skipped, same as a separate visit save.
 */
export async function noteLearnerVisit(
  userId: string,
  profile: UserProfileTouch,
  row: Pick<LearnerProgressRow, "appUses" | "nameCustom" | "exists">,
  context: SignInContext | null,
  at = new Date(),
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return;

  const now = at.toISOString();
  const identity = learnerIdentityPatch(profile, row.nameCustom, now);
  const visit = learnerVisitPatch(row.appUses, context, at);
  const patch = { ...identity, ...visit };

  if (!row.exists) {
    const inserted = await insertLearnerRow(supabase, userId, structuredClone(DEFAULT_PROGRESS), patch, now);
    if (!inserted) console.error("Supabase noteLearnerVisit insert failed");
    return;
  }

  const saved = await updateLearnerRow(supabase, userId, patch);
  if (!saved) console.error("Supabase noteLearnerVisit update failed");
}

/**
 * Progress, last-seen, and the visit in one write.
 * Throws when the progress itself cannot be stored.
 */
export async function writeLearnerProgress(
  userId: string,
  progress: StoredProgress,
  profile: UserProfileTouch,
  row: Pick<LearnerProgressRow, "appUses" | "nameCustom">,
  context: SignInContext | null,
  at = new Date(),
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Progress store is not configured");

  const now = at.toISOString();
  const identity = learnerIdentityPatch(profile, row.nameCustom, now);
  const visit = learnerVisitPatch(row.appUses, context, at);
  const saved = await upsertLearnerRow(supabase, userId, normalizeProgress(progress), {
    ...identity,
    ...visit,
    updated_at: now,
  });
  if (!saved) throw new Error("Supabase writeLearnerProgress failed");
}

async function insertLearnerRow(
  supabase: SupabaseClient,
  userId: string,
  progress: StoredProgress,
  patch: Record<string, unknown>,
  now: string,
): Promise<boolean> {
  let next: Record<string, unknown> = {
    user_id: userId,
    data: progress,
    updated_at: now,
    level_access: [],
    ...patch,
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { error } = await supabase.from(TABLE).insert(next);
    if (!error) return true;
    if (isDuplicateLearnerRow(error.message)) {
      return updateLearnerRow(supabase, userId, learnerTouch(next));
    }
    const stripped = stripOptionalLearnerColumns(next, error.message);
    if (!stripped) break;
    next = stripped;
  }

  const { error: fallbackError } = await supabase.from(TABLE).insert({
    user_id: userId,
    data: progress,
    updated_at: now,
  });
  if (!fallbackError) return updateLearnerRow(supabase, userId, learnerTouch(next));
  if (isDuplicateLearnerRow(fallbackError.message)) {
    return updateLearnerRow(supabase, userId, learnerTouch(next));
  }
  console.error("Supabase learner insert", fallbackError.message);
  return false;
}

function isDuplicateLearnerRow(message: string): boolean {
  return /duplicate key|unique constraint/i.test(message);
}

function learnerTouch(row: Record<string, unknown>): Record<string, unknown> {
  const touch = { ...row };
  delete touch.user_id;
  delete touch.data;
  delete touch.updated_at;
  delete touch.level_access;
  return touch;
}

async function updateLearnerRow(
  supabase: SupabaseClient,
  userId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  let next = { ...patch };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { error } = await supabase.from(TABLE).update(next).eq("user_id", userId);
    if (!error) return true;
    const stripped = stripOptionalLearnerColumns(next, error.message);
    if (!stripped) {
      console.error("Supabase learner touch", error.message);
      return false;
    }
    next = stripped;
  }
  return false;
}

async function upsertLearnerRow(
  supabase: SupabaseClient,
  userId: string,
  progress: StoredProgress,
  patch: Record<string, unknown>,
): Promise<boolean> {
  let next: Record<string, unknown> = { user_id: userId, data: progress, ...patch };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { error } = await supabase.from(TABLE).upsert(next, { onConflict: "user_id" });
    if (!error) return true;
    const stripped = stripOptionalLearnerColumns(next, error.message);
    if (!stripped) {
      const { error: fallbackError } = await supabase.from(TABLE).upsert(
        { user_id: userId, data: progress, updated_at: patch.updated_at ?? new Date().toISOString() },
        { onConflict: "user_id" },
      );
      if (fallbackError) console.error("Supabase learner progress", fallbackError.message);
      return !fallbackError;
    }
    next = stripped;
  }
  return false;
}

function stripOptionalLearnerColumns(
  patch: Record<string, unknown>,
  message: string,
): Record<string, unknown> | null {
  if ("app_uses" in patch && isMissingAppUsesColumn(message)) {
    noteMissingAppUsesColumn(message);
    const { app_uses: _uses, ...rest } = patch;
    return rest;
  }
  if ("image" in patch && isMissingImageColumn(message)) {
    noteMissingImageColumn(message);
    const { image: _image, ...rest } = patch;
    return rest;
  }
  return null;
}

export type UserProgressListItem = {
  userId: string;
  email: string | null;
  name: string | null;
  /** Google profile photo, when the column exists and a sign-in stored one. */
  image: string | null;
  lastLoginAt: string | null;
  updatedAt: string | null;
  /** CEFR slugs an admin has granted. Empty means every level stays locked. */
  levelAccess: string[];
  /** When false, Home hides "Luyện phỏng vấn theo nghề" entirely. */
  interviewAccess: boolean;
  /** Leben-in-Deutschland workplace slugs an admin has granted. */
  livingAccess: string[];
  /** Admin-only class label. Never returned by the learner progress API. */
  className: string | null;
  /** Google sign-ins from the last 90 days, oldest first. Not app-open visits. */
  signIns: SignInRecord[];
  /** Learner app visits from the last 90 days, oldest first. */
  appUses: AppUseRecord[];
  /**
   * Limited dashboard access. Staff can see stats and grant classes and
   * courses. Full admins are a separate allowlist and ignore this flag.
   */
  staff: boolean;
  /** Class teacher. Views assigned classes only. Not combined with staff. */
  teacher: boolean;
  /** Class labels this teacher may view. Empty when they are not a teacher. */
  teacherClasses: string[];
  progress: StoredProgress;
};

const LIST_PAGE_SIZE = 1000;

type RawProgressRow = {
  user_id: string;
  data?: unknown;
  updated_at?: string | null;
  email?: string | null;
  name?: string | null;
  image?: string | null;
  last_login_at?: string | null;
  deleted_at?: string | null;
  level_access?: unknown;
  class_name?: unknown;
  sign_ins?: unknown;
  sign_in_log?: unknown;
  app_uses?: unknown;
  staff?: unknown;
  teacher?: unknown;
  teacher_classes?: unknown;
  practiceDates?: unknown;
  lastPracticeDate?: unknown;
  streakTimeZone?: unknown;
  activity?: unknown;
  visits?: unknown;
  videos?: unknown;
  learn?: unknown;
  interview?: unknown;
  pwaInstalledAt?: unknown;
};

/** Accepts a JS array or a Postgres array literal such as `{a1-1,a1-2}`. */
export function readLevelAccess(value: unknown): string[] {
  const rawItems = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? parsePostgresTextArray(value)
      : [];
  const slugs: string[] = [];
  for (const item of rawItems) {
    if (typeof item !== "string") continue;
    const slug = item.trim();
    if (!slug || slugs.includes(slug)) continue;
    slugs.push(slug);
  }
  return slugs;
}

/** Class labels stored for a teacher. Same cleanup as a student's class. */
export function readTeacherClasses(value: unknown): string[] {
  const raw = readLevelAccess(value);
  const classes: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = readClassName(item);
    if (!name) continue;
    const key = name.toLocaleLowerCase("vi");
    if (seen.has(key)) continue;
    seen.add(key);
    classes.push(name);
  }
  return classes;
}

/** Admin class label. Empty and non-strings become "no class". */
export function readClassName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return normalized || null;
}

function parsePostgresTextArray(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "{}") return [];
  const inner =
    trimmed.startsWith("{") && trimmed.endsWith("}")
      ? trimmed.slice(1, -1)
      : trimmed;
  if (!inner) return [];
  return inner.split(",").map((item) => item.trim().replace(/^"|"$/g, ""));
}

export function trimSignIns(values: readonly string[], now = Date.now()): string[] {
  return trimSignInStamps(values, now);
}

function readSignIns(log: unknown, stamps: unknown): SignInRecord[] {
  return readSignInRecords(log, stamps);
}

function mapProgressRow(row: RawProgressRow): UserProgressListItem {
  const access = readLevelAccess(row.level_access);
  return {
    userId: row.user_id,
    email: typeof row.email === "string" ? row.email : null,
    name: typeof row.name === "string" ? row.name : null,
    image: googleProfileImage(row.image),
    lastLoginAt:
      typeof row.last_login_at === "string" ? row.last_login_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    levelAccess: withoutReservedAccess(access),
    interviewAccess: hasInterviewAccess(access),
    livingAccess: livingAccessFrom(access),
    className: readClassName(row.class_name),
    signIns: readSignIns(row.sign_in_log, row.sign_ins),
    appUses: readAppUseRecords(row.app_uses),
    staff: row.staff === true,
    teacher: row.teacher === true,
    teacherClasses: readTeacherClasses(row.teacher_classes),
    progress: normalizeProgress(progressSource(row)),
  };
}

function progressSource(row: RawProgressRow): Partial<StoredProgress> {
  const sliced =
    row.practiceDates !== undefined ||
    row.lastPracticeDate !== undefined ||
    row.streakTimeZone !== undefined ||
    row.activity !== undefined ||
    row.visits !== undefined ||
    row.videos !== undefined ||
    row.learn !== undefined ||
    row.interview !== undefined ||
    row.pwaInstalledAt !== undefined;
  if (!sliced) return (row.data ?? {}) as Partial<StoredProgress>;
  return {
    practiceDates: row.practiceDates as StoredProgress["practiceDates"],
    lastPracticeDate:
      typeof row.lastPracticeDate === "string" ? row.lastPracticeDate : undefined,
    streakTimeZone:
      typeof row.streakTimeZone === "string" ? row.streakTimeZone : undefined,
    activity: row.activity as StoredProgress["activity"],
    visits: row.visits as StoredProgress["visits"],
    videos: row.videos as StoredProgress["videos"],
    learn: row.learn as StoredProgress["learn"],
    interview: row.interview as StoredProgress["interview"],
    pwaInstalledAt:
      typeof row.pwaInstalledAt === "string" ? row.pwaInstalledAt : undefined,
  };
}

/** Whether this account already has a row, and whether the learner chose their name. */
async function readProfileTouch(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ exists: boolean; nameCustom: boolean } | "error"> {
  if (nameCustomColumnMissing) {
    const plain = await supabase.from(TABLE).select("user_id").eq("user_id", userId).maybeSingle();
    if (plain.error) {
      console.error("Supabase touchUserProfile read", plain.error.message);
      return "error";
    }
    return { exists: Boolean(plain.data), nameCustom: false };
  }
  const flagged = await supabase
    .from(TABLE)
    .select("user_id, name_custom")
    .eq("user_id", userId)
    .maybeSingle();
  if (!flagged.error) {
    const row = flagged.data as { name_custom?: unknown } | null;
    return { exists: Boolean(row), nameCustom: row?.name_custom === true };
  }
  if (!isMissingNameCustomColumn(flagged.error.message)) {
    console.error("Supabase touchUserProfile read", flagged.error.message);
    return "error";
  }
  noteMissingNameCustomColumn(flagged.error.message);
  const plain = await supabase.from(TABLE).select("user_id").eq("user_id", userId).maybeSingle();
  if (plain.error) {
    console.error("Supabase touchUserProfile read", plain.error.message);
    return "error";
  }
  return { exists: Boolean(plain.data), nameCustom: false };
}

/**
 * Best-effort identity + last-seen write. `last_login_at` is the last time
 * this account touched the app, not a Google sign-in. Progress JSON is never
 * overwritten here; missing profile columns (pre-migration) are ignored.
 */
export async function touchUserProfile(
  userId: string,
  profile: UserProfileTouch = {},
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  const now = new Date().toISOString();
  const existing = await readProfileTouch(supabase, userId);
  if (existing === "error") return;

  const image = imageWritesPaused() ? null : googleProfileImage(profile.image);
  const patch: {
    last_login_at: string;
    email?: string | null;
    name?: string | null;
    image?: string;
  } = { last_login_at: now };
  if (profile.email !== undefined) patch.email = profile.email;
  if (profile.name !== undefined && !existing.nameCustom) patch.name = profile.name;
  if (image) patch.image = image;

  if (existing.exists) {
    const { error } = await supabase.from(TABLE).update(patch).eq("user_id", userId);
    if (error && image && isMissingImageColumn(error.message)) {
      noteMissingImageColumn(error.message);
      const { image: _image, ...withoutImage } = patch;
      const { error: retryError } = await supabase
        .from(TABLE)
        .update(withoutImage)
        .eq("user_id", userId);
      if (retryError) console.error("Supabase touchUserProfile update", retryError.message);
      return;
    }
    if (error) {
      console.error("Supabase touchUserProfile update", error.message);
    }
    return;
  }

  const insertPayload = {
    user_id: userId,
    data: structuredClone(DEFAULT_PROGRESS),
    updated_at: now,
    level_access: [],
    ...patch,
  };
  const { error } = await supabase.from(TABLE).insert(insertPayload);

  if (error && image && isMissingImageColumn(error.message)) {
    noteMissingImageColumn(error.message);
    const { image: _image, ...withoutImage } = insertPayload;
    const { error: retryError } = await supabase.from(TABLE).insert(withoutImage);
    if (!retryError) return;
  }

  if (error) {
    const { error: fallbackError } = await supabase.from(TABLE).insert({
      user_id: userId,
      data: structuredClone(DEFAULT_PROGRESS),
      updated_at: now,
    });
    if (fallbackError) {
      console.error("Supabase touchUserProfile insert", fallbackError.message);
    }
  }
}

/**
 * One visit while a signed-in learner loads or saves progress.
 * The same device, browser, and city within 15 minutes stays one row.
 * A missing `app_uses` column is ignored until the SQL is re-run.
 */
export async function recordAppUse(
  userId: string,
  context: SignInContext,
  at = new Date(),
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId || appUseWritesPaused()) return;

  const { data, error } = await supabase
    .from(TABLE)
    .select("app_uses")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    if (isMissingAppUsesColumn(error.message)) {
      noteMissingAppUsesColumn(error.message);
      return;
    }
    console.error("Supabase recordAppUse read", error.message);
    return;
  }
  if (!data) return;

  const stampedAt = at.toISOString();
  const next = nextAppUseLog(
    (data as { app_uses?: unknown }).app_uses,
    {
      at: stampedAt,
      device: context.device,
      browser: context.browser,
      location: context.location,
    },
    at.getTime(),
  );
  if (!next.changed) return;

  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ app_uses: next.records })
    .eq("user_id", userId);
  if (updateError && isMissingAppUsesColumn(updateError.message)) {
    noteMissingAppUsesColumn(updateError.message);
    return;
  }
  if (updateError) console.error("Supabase recordAppUse update", updateError.message);
}

/**
 * Empty the sign-in and app-use logs. Progress, access, and the account stay.
 * Columns the SQL has not added yet are skipped.
 */
export async function clearUserSignInHistory(userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Progress store is not configured");

  const columns: { patch: Record<string, unknown[]>; missing: (message: string) => boolean }[] = [
    {
      patch: { sign_ins: [] },
      missing: (message) =>
        /sign_ins/i.test(message) && /does not exist|schema cache|could not find/i.test(message),
    },
    { patch: { sign_in_log: [] }, missing: isMissingSignInLogColumn },
    { patch: { app_uses: [] }, missing: isMissingAppUsesColumn },
  ];
  for (const { patch, missing } of columns) {
    const { error } = await supabase.from(TABLE).update(patch).eq("user_id", userId);
    if (error && !missing(error.message)) {
      throw new Error(`Could not clear sign-in history (${error.message}).`);
    }
  }
}

type SignInRow = {
  deleted_at?: string | null;
  sign_ins?: unknown;
  sign_in_log?: unknown;
  class_name?: unknown;
  name_custom?: unknown;
};

/**
 * `sign_ins` and `sign_in_log` are optional until `supabase/user_progress.sql`
 * has been re-run. A missing column must not skip the new-account Slack notice.
 */
async function readSignInRow(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ row: SignInRow | null; hasSignIns: boolean; hasSignInLog: boolean } | null> {
  const attempts: { columns: string; hasSignIns: boolean; hasSignInLog: boolean }[] = [
    {
      columns: "user_id, deleted_at, sign_ins, sign_in_log, class_name, name_custom",
      hasSignIns: true,
      hasSignInLog: true,
    },
    {
      columns: "user_id, deleted_at, sign_ins, sign_in_log, class_name",
      hasSignIns: true,
      hasSignInLog: true,
    },
    { columns: "user_id, deleted_at, sign_ins, class_name", hasSignIns: true, hasSignInLog: false },
    { columns: "user_id, deleted_at, sign_ins", hasSignIns: true, hasSignInLog: false },
    { columns: "user_id, deleted_at", hasSignIns: false, hasSignInLog: false },
    { columns: "user_id", hasSignIns: false, hasSignInLog: false },
  ];

  let lastMessage = "read failed";
  for (const attempt of attempts) {
    const { data, error } = await supabase
      .from(TABLE)
      .select(attempt.columns)
      .eq("user_id", userId)
      .maybeSingle();
    if (!error) {
      return {
        row: (data as SignInRow | null) ?? null,
        hasSignIns: attempt.hasSignIns,
        hasSignInLog: attempt.hasSignInLog,
      };
    }
    lastMessage = error.message;
  }

  console.error("Supabase recordUserSignIn read", lastMessage);
  return null;
}

/** Name and photo for a profile another learner can open. Null when there is no row. */
export async function readLearnerCard(
  userId: string,
): Promise<{ name: string | null; image: string | null } | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return null;
  const withImage = await supabase.from(TABLE).select("name, image").eq("user_id", userId).maybeSingle();
  if (withImage.error && isMissingImageColumn(withImage.error.message)) {
    const nameOnly = await supabase.from(TABLE).select("name").eq("user_id", userId).maybeSingle();
    if (nameOnly.error || !nameOnly.data) return null;
    const row = nameOnly.data as { name?: unknown };
    return { name: typeof row.name === "string" ? row.name : null, image: null };
  }
  if (withImage.error || !withImage.data) {
    if (withImage.error) console.error("Supabase readLearnerCard", withImage.error.message);
    return null;
  }
  const row = withImage.data as { name?: unknown; image?: unknown };
  return {
    name: typeof row.name === "string" ? row.name : null,
    image: googleProfileImage(row.image),
  };
}

/** The name stored for this learner, or null when there is no row. */
export async function readLearnerName(userId: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return null;
  const { data, error } = await supabase.from(TABLE).select("name").eq("user_id", userId).maybeSingle();
  if (error) {
    console.error("Supabase readLearnerName", error.message);
    return null;
  }
  const row = data as { name?: unknown } | null;
  return typeof row?.name === "string" ? row.name : null;
}

/**
 * Store the name the learner typed. A later Google sign-in keeps it once
 * `name_custom` exists. Until that column is added, the name is still saved
 * and the next sign-in can replace it.
 */
export async function renameLearner(
  userId: string,
  name: string,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const parsed = parseDisplayName(name);
  if (!parsed) {
    return { ok: false, error: "Tên cần từ 2 đến 30 chữ, không chứa ký tự đặc biệt." };
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) return { ok: false, error: "Không lưu được tên lúc này." };

  const apply = (patch: Record<string, unknown>) =>
    supabase.from(TABLE).update(patch).eq("user_id", userId).select("user_id").maybeSingle();

  let result = nameCustomColumnMissing
    ? await apply({ name: parsed })
    : await apply({ name: parsed, name_custom: true });
  if (result.error && isMissingNameCustomColumn(result.error.message)) {
    noteMissingNameCustomColumn(result.error.message);
    result = await apply({ name: parsed });
  }
  if (result.error) {
    console.error("Supabase renameLearner", result.error.message);
    return { ok: false, error: "Không lưu được tên. Thử lại sau một lúc." };
  }
  if (!result.data) return { ok: false, error: "Không lưu được tên. Hãy đăng nhập lại." };
  return { ok: true, name: parsed };
}

/**
 * Append a Google sign-in. Called only when the Auth.js jwt callback receives
 * `account` (a real sign-in), never from a progress heartbeat.
 * `last_login_at` is left alone so it can keep meaning "last seen".
 * Returns whether a provided profile photo was stored.
 */
export async function recordUserSignIn(
  userId: string,
  profile: UserProfileTouch = {},
  at = new Date(),
  context: SignInContext = { device: null, browser: null, location: null },
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return false;

  const existing = await readSignInRow(supabase, userId);
  if (!existing) return false;

  const { row, hasSignIns, hasSignInLog } = existing;
  const stampedAt = at.toISOString();
  const signIns = hasSignIns
    ? trimSignIns([...readSignInRecords(null, row?.sign_ins).map((entry) => entry.at), stampedAt], at.getTime())
    : null;
  const signInLog =
    hasSignInLog && !signInLogWritesPaused()
      ? nextSignInLog(
          row?.sign_in_log,
          {
            at: stampedAt,
            device: context.device,
            browser: context.browser,
            location: context.location,
          },
          at.getTime(),
        )
      : null;
  const requestedImage = googleProfileImage(profile.image);
  const image = requestedImage && !imageWritesPaused() ? requestedImage : null;
  const keepChosenName = row?.name_custom === true;
  const identity = {
    ...(profile.email !== undefined ? { email: profile.email } : {}),
    ...(profile.name !== undefined && !keepChosenName ? { name: profile.name } : {}),
    ...(image ? { image } : {}),
  };
  const isNewAccount = !row || Boolean(row.deleted_at);
  const pending = profile.email
    ? await readPendingGrantForSignIn(supabase, profile.email)
    : null;
  const nextLevelAccess =
    pending && pending.slugs.length > 0
      ? levelAccessAfterPreUnlock(
          isNewAccount ? [] : await getUserLevelAccess(userId),
          pending.slugs,
          isNewAccount,
        )
      : null;
  const existingClass = readClassName(row?.class_name);
  const nextClass =
    pending?.className && (isNewAccount || !existingClass) ? pending.className : null;
  const roleFields = pending?.role
    ? pendingRolePatch(pending.role, pending.className, pending.teacherClasses)
    : {};
  // The 14 days start when they open the app, not here. See getViewerTrial.
  const trialFields = pending?.trial ? { trial_granted_at: stampedAt, trial_ends_at: null } : {};
  let imageSaved = !requestedImage;
  let wroteAccount = false;

  if (row) {
    let patch: Record<string, unknown> = {
      ...identity,
      ...(signIns ? { sign_ins: signIns } : {}),
      ...(signInLog ? { sign_in_log: signInLog } : {}),
      ...(nextLevelAccess ? { level_access: nextLevelAccess } : {}),
      ...(nextClass ? { class_name: nextClass } : {}),
      ...roleFields,
      ...trialFields,
    };
    if (Object.keys(patch).length > 0) {
      let updateError = (
        await supabase.from(TABLE).update(patch).eq("user_id", userId)
      ).error;
      if (updateError && signInLog && isMissingSignInLogColumn(updateError.message)) {
        noteMissingSignInLogColumn(updateError.message);
        const { sign_in_log: _log, ...withoutLog } = patch;
        patch = withoutLog;
        if (Object.keys(patch).length > 0) {
          updateError = (
            await supabase.from(TABLE).update(patch).eq("user_id", userId)
          ).error;
        } else {
          updateError = null;
        }
      }
      if (updateError && image && isMissingImageColumn(updateError.message)) {
        noteMissingImageColumn(updateError.message);
        const { image: _image, ...withoutImage } = patch;
        if (Object.keys(withoutImage).length > 0) {
          const { error: retryError } = await supabase
            .from(TABLE)
            .update(withoutImage)
            .eq("user_id", userId);
          if (retryError) {
            console.error("Supabase recordUserSignIn update", retryError.message);
            return false;
          }
          wroteAccount = true;
        }
      } else if (updateError) {
        console.error("Supabase recordUserSignIn update", updateError.message);
        return false;
      } else {
        wroteAccount = true;
        if (image) imageSaved = true;
      }
    }
  } else {
    const now = at.toISOString();
    let payload: Record<string, unknown> = {
      user_id: userId,
      data: structuredClone(DEFAULT_PROGRESS),
      updated_at: now,
      level_access: nextLevelAccess ?? [],
      ...(nextClass ? { class_name: nextClass } : {}),
      ...roleFields,
      ...trialFields,
      ...(signIns ? { sign_ins: signIns } : {}),
      ...(signInLog ? { sign_in_log: signInLog } : {}),
      ...identity,
    };
    let insertError = (await supabase.from(TABLE).insert(payload)).error;
    if (insertError && signInLog && isMissingSignInLogColumn(insertError.message)) {
      noteMissingSignInLogColumn(insertError.message);
      const { sign_in_log: _log, ...withoutLog } = payload;
      payload = withoutLog;
      insertError = (await supabase.from(TABLE).insert(payload)).error;
    }
    if (insertError && image && isMissingImageColumn(insertError.message)) {
      noteMissingImageColumn(insertError.message);
      const { image: _image, ...withoutImage } = payload;
      const { error: retryError } = await supabase.from(TABLE).insert(withoutImage);
      if (retryError) {
        console.error("Supabase recordUserSignIn insert", retryError.message);
        return false;
      }
      wroteAccount = true;
    } else if (insertError) {
      console.error("Supabase recordUserSignIn insert", insertError.message);
      return false;
    } else {
      wroteAccount = true;
      if (image) imageSaved = true;
    }
  }

  if (wroteAccount && pending && profile.email) {
    await forgetPendingLevelGrant(profile.email);
  }
  if (isNewAccount) {
    await notifyNewUser(
      profile,
      pending
        ? {
            className: pending.className,
            slugs: pending.slugs,
            role: pending.role,
            teacherClasses: pending.teacherClasses,
            trial: pending.trial,
          }
        : null,
    );
  }
  return imageSaved;
}

/**
 * Store a Google profile photo on an account that already exists.
 * Used for sessions issued before the photo was saved. Does not create a row.
 */
export async function rememberUserImage(userId: string, image: string): Promise<boolean> {
  const safe = googleProfileImage(image);
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId || !safe || imageWritesPaused()) return false;

  const { data, error } = await supabase
    .from(TABLE)
    .update({ image: safe })
    .eq("user_id", userId)
    .select("user_id")
    .maybeSingle();
  if (error) {
    if (isMissingImageColumn(error.message)) {
      noteMissingImageColumn(error.message);
      return false;
    }
    console.error("Supabase rememberUserImage", error.message);
    return false;
  }
  return Boolean(data);
}

const CEFR_LEVEL_LABELS = new Map(
  (chaptersFile as { level?: unknown; slug?: unknown }[]).flatMap((entry) =>
    typeof entry.slug === "string" && typeof entry.level === "string"
      ? [[entry.slug, entry.level] as const]
      : [],
  ),
);

const LIVING_WORKPLACE_LABELS = new Map(
  parseLivingWorkplaces(workplacesFile).map((place) => [place.slug, place.label]),
);

type NewUserSlackAccess = {
  className: string | null;
  slugs: readonly string[];
  role: PendingAccountRole | null;
  teacherClasses: readonly string[];
  trial?: boolean;
};

function slackLevelName(slug: string): string {
  if (slug === INTERVIEW_ACCESS_SLUG) return "Interview";
  const workplace = workplaceFromAccessSlug(slug);
  if (workplace) {
    const label = LIVING_WORKPLACE_LABELS.get(workplace) ?? workplace;
    return `Leben in Deutschland (${label})`;
  }
  return CEFR_LEVEL_LABELS.get(slug) ?? slug;
}

function slackClassLabel(access: NewUserSlackAccess): string {
  if (access.role === "teacher" && access.teacherClasses.length > 0) {
    return access.teacherClasses.join(", ");
  }
  return access.className?.trim() || "none";
}

/** Text posted when an account is created, or when a deleted account signs in again. */
export function newUserSlackText(
  profile: UserProfileTouch,
  access: NewUserSlackAccess | null,
): string {
  const name = profile.name?.trim() || "Unknown";
  const email = profile.email?.trim() || "no email";
  const lines = [`New account: ${name} (${email})`];
  if (!access) {
    lines.push("Pre-unlocked: no");
    return lines.join("\n");
  }
  const role =
    access.role === "staff" ? "staff" : access.role === "teacher" ? "teacher" : null;
  if (access.trial) lines.push("Free trial: yes");
  lines.push(role ? `Pre-unlocked: yes (${role})` : "Pre-unlocked: yes");
  lines.push(`Class: ${slackClassLabel(access)}`);
  const levels = access.slugs.map(slackLevelName);
  lines.push(`Levels: ${levels.length > 0 ? levels.join(", ") : "none"}`);
  return lines.join("\n");
}

/** Posts when an account is created, or when a deleted account signs in again. */
async function notifyNewUser(
  profile: UserProfileTouch,
  access: NewUserSlackAccess | null,
): Promise<void> {
  const url = process.env.SLACK_NEW_USER_WEBHOOK_URL?.trim();
  if (!url) {
    console.error("Slack new-user webhook is not configured");
    return;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: newUserSlackText(profile, access),
      }),
    });
    if (!response.ok) {
      console.error("Slack new-user webhook", response.status);
    }
  } catch (error) {
    console.error("Slack new-user webhook", error);
  }
}

/**
 * How much of each progress document an admin screen needs.
 * `account` is identity, the small streak fields, and whether the app is installed.
 * `activity` adds visits, daily activity, video watch state, and app-use clients.
 * `videos` is the watch map plus visits (per-video playback seconds) for the videos board.
 * `levels` adds lesson and interview progress for the level paths.
 * `outreach` adds lesson and interview progress on top of daily activity, for the support list.
 */
export type AdminListSlice = "account" | "activity" | "levels" | "videos" | "outreach";

const ADMIN_PROFILE_COLUMNS = [
  "user_id, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, staff, teacher, teacher_classes",
  "user_id, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, staff",
  "user_id, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name",
  "user_id, updated_at, email, name, last_login_at, deleted_at, level_access, class_name",
  "user_id, updated_at, email, name, last_login_at, deleted_at, level_access",
  "user_id, updated_at, email, name, last_login_at, deleted_at",
  "user_id, updated_at, email, name, last_login_at",
  "user_id, updated_at",
];

const FULL_PROGRESS_COLUMNS = [
  "user_id, data, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, sign_ins, sign_in_log, app_uses, staff, teacher, teacher_classes",
  "user_id, data, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, sign_ins, sign_in_log, app_uses, staff",
  "user_id, data, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, sign_ins, sign_in_log, staff",
  "user_id, data, updated_at, email, name, image, last_login_at, deleted_at, level_access, class_name, sign_ins, staff",
  "user_id, data, updated_at, email, name, last_login_at, deleted_at, level_access, class_name, sign_ins",
  "user_id, data, updated_at, email, name, last_login_at, deleted_at, level_access, class_name",
  "user_id, data, updated_at, email, name, last_login_at, deleted_at, level_access",
  "user_id, data, updated_at, email, name, last_login_at, deleted_at",
  "user_id, data, updated_at, email, name, last_login_at",
  "user_id, data, updated_at",
];

function sliceProgressColumns(slice: AdminListSlice): string {
  const keys = [
    "practiceDates:data->practiceDates",
    "lastPracticeDate:data->lastPracticeDate",
    "streakTimeZone:data->streakTimeZone",
    "activity:data->activity",
    "pwaInstalledAt:data->pwaInstalledAt",
  ];
  if (slice === "activity" || slice === "videos" || slice === "levels") {
    keys.push("videos:data->videos");
  }
  if (slice === "activity" || slice === "videos") keys.push("visits:data->visits");
  if (slice === "levels" || slice === "outreach") {
    keys.push("learn:data->learn", "interview:data->interview");
  }
  return keys.join(", ");
}

async function fetchProgressPages(
  client: SupabaseClient,
  columns: string,
): Promise<RawProgressRow[] | null> {
  const rows: RawProgressRow[] = [];
  let from = 0;
  const hideDeleted = columns.includes("deleted_at");
  for (;;) {
    let query = client.from(TABLE).select(columns);
    if (hideDeleted) query = query.is("deleted_at", null);
    const { data, error } = await query.range(from, from + LIST_PAGE_SIZE - 1);
    if (error) return null;
    const page = (data ?? []) as unknown as RawProgressRow[];
    rows.push(...page);
    if (page.length < LIST_PAGE_SIZE) return rows;
    from += LIST_PAGE_SIZE;
  }
}

function listedProgress(rows: readonly RawProgressRow[]): UserProgressListItem[] {
  return rows.filter((row) => !row.deleted_at).map(mapProgressRow);
}

export async function listAllUserProgress(
  slice: AdminListSlice = "account",
): Promise<UserProgressListItem[]> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];

  const progressColumns = sliceProgressColumns(slice);
  const withSignIns = slice === "activity";
  for (const profile of ADMIN_PROFILE_COLUMNS) {
    const base = `${profile}, ${progressColumns}`;
    const sets = withSignIns
      ? [`${base}, sign_ins, app_uses`, `${base}, sign_ins`, base]
      : [base];
    for (const columns of sets) {
      const result = await fetchProgressPages(supabase, columns);
      if (result) return listedProgress(result);
    }
  }

  // A project that rejects JSON-key selects still opens the dashboard.
  console.error(
    "Supabase listAllUserProgress",
    `slice ${slice} failed, reading full progress documents`,
  );
  for (const columns of FULL_PROGRESS_COLUMNS) {
    const result = await fetchProgressPages(supabase, columns);
    if (result) return listedProgress(result);
  }
  console.error("Supabase listAllUserProgress", "every column set failed");
  return [];
}

/**
 * Wipe an account's progress and leave a tombstone. The tombstone is what
 * revokes sessions that were issued before the deletion, so a signed-in
 * browser cannot push its stale local progress back into the table.
 */
export async function deleteUserAccount(userId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Progress store is not configured");
  }

  await deleteUserXpAwards(supabase, userId);
  await deleteUserListeningRuns(supabase, userId);
  await deleteUserJumpRuns(supabase, userId, "all");
  // These stores import this module, so a static import here would cycle.
  const { deleteUserBadges } = await import("@/lib/badge-store");
  const { deleteUserDuelXp, forgetStudiedClips } = await import("@/lib/duel-store");
  const { deleteUserQuestClaims } = await import("@/lib/quest-store");
  const { deleteUserBlitzrunde } = await import("@/lib/blitzrunde-store");
  await deleteUserBadges(userId);
  await deleteUserDuelXp(userId);
  await forgetStudiedClips(userId, "all");
  await deleteUserQuestClaims(userId);
  await deleteUserBlitzrunde(userId);
  const { deleteGrammarWorldRuns } = await import("@/lib/grammar-world-runs-store");
  await deleteGrammarWorldRuns(userId, "all");
  const { deleteUserSessionRatings } = await import("@/lib/session-rating-store");
  await deleteUserSessionRatings(userId);

  const now = new Date().toISOString();
  const { error } = await supabase.from(TABLE).upsert(
    {
      user_id: userId,
      data: structuredClone(DEFAULT_PROGRESS),
      updated_at: now,
      email: null,
      name: null,
      last_login_at: null,
      deleted_at: now,
      revoked_before: now,
    },
    { onConflict: "user_id" },
  );

  if (error) {
    throw new Error(
      `Could not delete this account (${error.message}). Run supabase/user_progress.sql once to add the deleted_at and revoked_before columns.`,
    );
  }
  forgetAccountAccess(userId);

  // A later sign-in starts locked again. Ignore a missing column so delete
  // still works before the level_access migration is applied.
  const { error: accessError } = await supabase
    .from(TABLE)
    .update({ level_access: [], trial_granted_at: null, trial_ends_at: null })
    .eq("user_id", userId);
  if (accessError) {
    console.error("Supabase deleteUserAccount level_access", accessError.message);
  }

  const { error: classError } = await supabase
    .from(TABLE)
    .update({ class_name: null })
    .eq("user_id", userId);
  if (classError) {
    console.error("Supabase deleteUserAccount class_name", classError.message);
  }

  const { error: staffError } = await supabase
    .from(TABLE)
    .update({ staff: false })
    .eq("user_id", userId);
  if (staffError) {
    console.error("Supabase deleteUserAccount staff", staffError.message);
  }

  const { error: teacherError } = await supabase
    .from(TABLE)
    .update({ teacher: false, teacher_classes: [] })
    .eq("user_id", userId);
  if (teacherError) {
    console.error("Supabase deleteUserAccount teacher", teacherError.message);
  }

  const { error: traceError } = await supabase
    .from(TABLE)
    .update({
      image: null,
      sign_ins: [],
      sign_in_log: [],
      app_uses: [],
      onboarding_completed_at: null,
      onboarding_reset_at: null,
    })
    .eq("user_id", userId);
  if (traceError) {
    console.error("Supabase deleteUserAccount traces", traceError.message);
  }
}

type UserAccessRow = {
  levelAccess: string[];
  className: string | null;
  trialGrantedAt: string | null;
  trialEndsAt: string | null;
};

/**
 * One small read per request for the level grants, the class and the trial
 * dates, so the session rating and trial checks on Home cost no extra query.
 */
const getUserAccessRow = cache(async (userId: string): Promise<UserAccessRow> => {
  const none: UserAccessRow = { levelAccess: [], className: null, trialGrantedAt: null, trialEndsAt: null };
  const supabase = getSupabaseAdmin();
  if (!supabase) return none;

  const { data, error } = await supabase
    .from(TABLE)
    .select("level_access, class_name, trial_granted_at, trial_ends_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) console.error("Supabase getUserAccessRow", error.message);
  if (error || !data) return none;
  const row = data as {
    level_access?: unknown;
    class_name?: unknown;
    trial_granted_at?: unknown;
    trial_ends_at?: unknown;
  };
  return {
    levelAccess: readLevelAccess(row.level_access),
    className: readClassName(row.class_name),
    trialGrantedAt: readTimestamp(row.trial_granted_at),
    trialEndsAt: readTimestamp(row.trial_ends_at),
  };
});

function readTimestamp(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * CEFR slugs granted to this learner. Missing rows and a missing column both
 * mean no access, so a new sign-up stays locked until an admin grants a level.
 * A free trial is not in this list. See `getViewerTrial`.
 */
export const getUserLevelAccess = cache(
  async (userId: string): Promise<string[]> => (await getUserAccessRow(userId)).levelAccess,
);

/**
 * The signed-in learner's trial, or null. The first call after the grant
 * starts the 14 days, so only call this for the person making the request,
 * never for a student an admin is looking at.
 */
export const getViewerTrial = cache(async (userId: string): Promise<TrialView | null> => {
  const row = await getUserAccessRow(userId);
  const now = new Date();
  const state = trialState(
    { grantedAt: row.trialGrantedAt, endsAt: row.trialEndsAt, levels: withoutReservedAccess(row.levelAccess) },
    now,
  );
  if (state === "none") return null;
  const endsAt = row.trialEndsAt ?? (await startTrial(userId, now));
  return {
    userId,
    status: state === "ended" ? "ended" : "active",
    endsAt,
    daysLeft: trialDaysLeft(endsAt, now),
  };
});

/** Stamps the end date once. Two tabs opening together agree on the same day. */
async function startTrial(userId: string, now: Date): Promise<string> {
  const endsAt = trialEndAfter(now).toISOString();
  const supabase = getSupabaseAdmin();
  if (!supabase) return endsAt;
  const { error } = await supabase
    .from(TABLE)
    .update({ trial_ends_at: endsAt })
    .eq("user_id", userId)
    .is("trial_ends_at", null);
  // Not stamped: the trial stays open and the next page tries again.
  if (error) console.error("Supabase startTrial", error.message);
  return endsAt;
}

export type AdminTrialRow = {
  /** Null while the email has not signed in. */
  userId: string | null;
  email: string | null;
  name: string | null;
  /** "none" is a trial learner who now has a paid level. */
  state: TrialState;
  grantedAt: string | null;
  endsAt: string | null;
  daysLeft: number | null;
  lastSeenAt: string | null;
  lessonsDone: number;
};

/** Every trial, newest first. `null` means the trial columns could not be read. */
export async function listAdminTrials(now = new Date()): Promise<AdminTrialRow[] | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];
  // Only three completion stamps are read out of the progress document.
  const [accounts, pending] = await Promise.all([
    supabase
      .from(TABLE)
      .select(
        "user_id, email, name, level_access, last_login_at, trial_granted_at, trial_ends_at, l1:data->learn->lektion-1->>completedAt, l2:data->learn->lektion-2->>completedAt, l3:data->learn->lektion-3->>completedAt",
      )
      .not("trial_granted_at", "is", null)
      .is("deleted_at", null)
      .order("trial_granted_at", { ascending: false })
      .limit(300),
    supabase
      .from(PENDING_ACCESS_TABLE)
      .select("email, updated_at")
      .eq("trial", true)
      .order("updated_at", { ascending: false })
      .limit(300),
  ]);
  if (accounts.error || pending.error) {
    console.error("Supabase listAdminTrials", accounts.error?.message ?? pending.error?.message);
    return null;
  }
  const waiting = (pending.data ?? []).map((value): AdminTrialRow => {
    const row = value as { email?: unknown; updated_at?: unknown };
    return {
      userId: null,
      email: typeof row.email === "string" ? row.email : null,
      name: null,
      state: "waiting",
      grantedAt: readTimestamp(row.updated_at),
      endsAt: null,
      daysLeft: null,
      lastSeenAt: null,
      lessonsDone: 0,
    };
  });
  const started = (accounts.data ?? []).map((value): AdminTrialRow => {
    const row = value as unknown as Record<string, unknown>;
    const grantedAt = readTimestamp(row.trial_granted_at);
    const endsAt = readTimestamp(row.trial_ends_at);
    return {
      userId: String(row.user_id),
      email: typeof row.email === "string" ? row.email : null,
      name: typeof row.name === "string" ? row.name : null,
      state: trialState(
        { grantedAt, endsAt, levels: withoutReservedAccess(readLevelAccess(row.level_access)) },
        now,
      ),
      grantedAt,
      endsAt,
      daysLeft: endsAt ? trialDaysLeft(endsAt, now) : null,
      lastSeenAt: readTimestamp(row.last_login_at),
      lessonsDone: [row.l1, row.l2, row.l3].filter(Boolean).length,
    };
  });
  return [...waiting, ...started];
}

type TrialWrite = { ok: true } | { ok: false; error: string };

/**
 * Give this email a trial. An account without a level gets it right away,
 * once. An email that has never signed in waits in pending_level_access.
 */
export async function grantTrial(email: string, now = new Date()): Promise<TrialWrite> {
  const supabase = getSupabaseAdmin();
  const normalized = normalizeGrantEmail(email);
  if (!supabase) return { ok: false, error: "Cloud progress store is not configured" };
  if (!normalized) return { ok: false, error: "Enter a valid email address." };

  const userId = await findActiveUserIdByEmail(normalized);
  if (userId) {
    const { data, error } = await supabase
      .from(TABLE)
      .select("level_access, staff, teacher, trial_granted_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) return { ok: false, error: "Could not read this account. Try again." };
    if (data.staff || data.teacher) return { ok: false, error: "Staff and teachers do not need a trial." };
    if (withoutReservedAccess(readLevelAccess(data.level_access)).length > 0) {
      return { ok: false, error: "This person already has a course." };
    }
    if (data.trial_granted_at) {
      return { ok: false, error: "This account already had a trial. Use Extend in the list instead." };
    }
    const { error: writeError } = await supabase
      .from(TABLE)
      .update({ trial_granted_at: now.toISOString(), trial_ends_at: null })
      .eq("user_id", userId)
      .is("trial_granted_at", null);
    return writeError ? { ok: false, error: writeError.message } : { ok: true };
  }

  const { data: waiting, error: readError } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .select("level_access, role, trial")
    .eq("email", normalized)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (waiting?.trial) return { ok: false, error: "This email already has a trial waiting." };
  if (waiting && (waiting.role || withoutReservedAccess(readLevelAccess(waiting.level_access)).length > 0)) {
    return { ok: false, error: "This email is already pre-unlocked with a course or a role." };
  }
  // Only these columns, so a class already waiting for this email is kept.
  const { error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .upsert({ email: normalized, trial: true, updated_at: now.toISOString() }, { onConflict: "email" });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Add 7 days, or end the trial now. */
export async function changeTrial(
  userId: string,
  change: "extend" | "end",
  now = new Date(),
): Promise<TrialWrite> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { ok: false, error: "Cloud progress store is not configured" };
  const { data, error } = await supabase
    .from(TABLE)
    .select("trial_granted_at, trial_ends_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data?.trial_granted_at) return { ok: false, error: "This account has no trial." };
  const current = readTimestamp(data.trial_ends_at);
  if (change === "extend" && !current) {
    return { ok: false, error: "This trial has not started yet. They still get the full 14 days." };
  }
  const next = change === "end" ? now : extendedTrialEnd(current, now);
  const { error: writeError } = await supabase
    .from(TABLE)
    .update({ trial_ends_at: next.toISOString() })
    .eq("user_id", userId);
  return writeError ? { ok: false, error: writeError.message } : { ok: true };
}

/** Take back a trial from an email that has not signed in. Other pre-unlocks on it stay. */
export async function removePendingTrial(email: string): Promise<TrialWrite> {
  const supabase = getSupabaseAdmin();
  const normalized = normalizeGrantEmail(email);
  if (!supabase || !normalized) return { ok: false, error: "Enter a valid email address." };
  const { error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .update({ trial: false })
    .eq("email", normalized);
  if (error) return { ok: false, error: error.message };
  const { error: deleteError } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .delete()
    .eq("email", normalized)
    .eq("level_access", "{}")
    .is("class_name", null)
    .is("role", null);
  return deleteError ? { ok: false, error: deleteError.message } : { ok: true };
}

/** Trials ending in the next few days, by user id. One small read for the daily push run. */
export async function listEndingTrials(now: Date): Promise<Map<string, string>> {
  const ending = new Map<string, string>();
  const supabase = getSupabaseAdmin();
  if (!supabase) return ending;
  const { data, error } = await supabase
    .from(TABLE)
    .select("user_id, level_access, trial_ends_at")
    .gt("trial_ends_at", now.toISOString())
    .lt("trial_ends_at", new Date(now.getTime() + 4 * 24 * 60 * 60 * 1000).toISOString());
  if (error) {
    console.error("Supabase listEndingTrials", error.message);
    return ending;
  }
  for (const row of data ?? []) {
    const endsAt = readTimestamp(row.trial_ends_at);
    if (!endsAt || withoutReservedAccess(readLevelAccess(row.level_access)).length > 0) continue;
    ending.set(String(row.user_id), endsAt);
  }
  return ending;
}

/** Share of right answers across these Lektionen's practice parts, or null before the first one. */
export async function readPracticeAccuracy(
  userId: string,
  lessonKeys: readonly string[],
): Promise<number | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const { data, error } = await supabase
    .from(RUNS_TABLE)
    .select("accuracy, answered_count")
    .eq("user_id", userId)
    .in("lesson_key", [...lessonKeys])
    .limit(300);
  if (error) {
    console.error("Supabase readPracticeAccuracy", error.message);
    return null;
  }
  let answered = 0;
  let right = 0;
  for (const row of data ?? []) {
    answered += Number(row.answered_count);
    right += Number(row.accuracy) * Number(row.answered_count);
  }
  return answered > 0 ? Math.round(right / answered) : null;
}

/** Pre-assigned dashboard role. Empty means the account signs in as a learner. */
export type PendingAccountRole = "staff" | "teacher";

export function readPendingAccountRole(value: unknown): PendingAccountRole | null {
  return value === "staff" || value === "teacher" ? value : null;
}

export type PendingLevelGrant = {
  email: string;
  levelAccess: string[];
  interviewAccess: boolean;
  livingAccess: string[];
  className: string | null;
  role: PendingAccountRole | null;
  /** Classes this teacher can open. Empty unless role is teacher. */
  teacherClasses: string[];
  updatedAt: string | null;
};

function mapPendingGrant(row: {
  email?: unknown;
  level_access?: unknown;
  class_name?: unknown;
  role?: unknown;
  teacher_classes?: unknown;
  updated_at?: unknown;
}): PendingLevelGrant | null {
  if (typeof row.email !== "string") return null;
  const email = normalizeGrantEmail(row.email);
  if (!email) return null;
  const access = readLevelAccess(row.level_access);
  const role = readPendingAccountRole(row.role);
  const className = readClassName(row.class_name);
  const listed = readTeacherClasses(row.teacher_classes);
  return {
    email,
    levelAccess: withoutReservedAccess(access),
    interviewAccess: hasInterviewAccess(access),
    livingAccess: livingAccessFrom(access),
    className,
    role,
    teacherClasses:
      role === "teacher" ? (listed.length > 0 ? listed : readTeacherClasses(className ? [className] : [])) : [],
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

function pendingGrantIsActive(grant: PendingLevelGrant): boolean {
  return (
    grant.levelAccess.length > 0 ||
    grant.interviewAccess ||
    grant.livingAccess.length > 0 ||
    Boolean(grant.className) ||
    Boolean(grant.role)
  );
}

/** Flags copied onto user_progress when this email signs in. */
function pendingRolePatch(
  role: PendingAccountRole,
  className: string | null,
  teacherClasses: readonly string[],
): Record<string, unknown> {
  if (role === "staff") return { staff: true, teacher: false, teacher_classes: [] };
  const classes = readTeacherClasses(
    teacherClasses.length > 0 ? teacherClasses : className ? [className] : [],
  );
  return { staff: false, teacher: true, teacher_classes: classes };
}

function isMissingPendingColumn(message: string, column: string): boolean {
  return new RegExp(column, "i").test(message) && /does not exist|schema cache|could not find/i.test(message);
}

function isMissingPendingClassColumn(message: string): boolean {
  return isMissingPendingColumn(message, "class_name");
}

function isMissingPendingRoleColumn(message: string): boolean {
  return isMissingPendingColumn(message, "\\brole\\b");
}

function isMissingPendingTeacherClassesColumn(message: string): boolean {
  return isMissingPendingColumn(message, "teacher_classes");
}

/** Active account for this email, if one has already signed in. */
export async function findActiveUserIdByEmail(email: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const normalized = normalizeGrantEmail(email);
  if (!supabase || !normalized) return null;

  const { data, error } = await supabase
    .from(TABLE)
    .select("user_id, deleted_at")
    .ilike("email", exactEmailIlike(normalized))
    .limit(5);

  if (error) {
    throw new Error(
      `Could not check this email (${error.message}). Run supabase/user_progress.sql once.`,
    );
  }

  const match = (data ?? []).find(
    (row) =>
      typeof row.user_id === "string" &&
      row.user_id &&
      !row.deleted_at,
  );
  return match && typeof match.user_id === "string" ? match.user_id : null;
}

/** `null` means the pending-grant table could not be read. */
export async function listPendingLevelGrants(): Promise<PendingLevelGrant[] | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];

  let { data, error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .select("email, level_access, class_name, role, teacher_classes, updated_at")
    .order("email", { ascending: true })
    .limit(500);

  if (error && isMissingPendingTeacherClassesColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("email, level_access, class_name, role, updated_at")
      .order("email", { ascending: true })
      .limit(500);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error && isMissingPendingRoleColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("email, level_access, class_name, updated_at")
      .order("email", { ascending: true })
      .limit(500);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error && isMissingPendingClassColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("email, level_access, updated_at")
      .order("email", { ascending: true })
      .limit(500);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    const missingTable = /does not exist|schema cache|could not find/i.test(error.message);
    if (!missingTable) {
      console.error("Supabase listPendingLevelGrants", error.message);
    }
    return null;
  }

  const grants: PendingLevelGrant[] = [];
  for (const row of data ?? []) {
    const grant = mapPendingGrant(row);
    if (grant && pendingGrantIsActive(grant)) {
      grants.push(grant);
    }
  }
  return grants;
}

/**
 * Class names of learner pre-unlocks that have not signed in. Staff and
 * teacher pre-unlocks are left out. `null` when the table cannot be read.
 * One small read: class name and role only, not the course list.
 */
export async function listPendingLearnerClassNames(): Promise<string[] | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];

  let { data, error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .select("class_name, role")
    .limit(500);

  if (error && isMissingPendingRoleColumn(error.message)) {
    const fallback = await supabase.from(PENDING_ACCESS_TABLE).select("class_name").limit(500);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error && isMissingPendingClassColumn(error.message)) return [];

  if (error) {
    const missingTable = /does not exist|schema cache|could not find/i.test(error.message);
    if (!missingTable) console.error("Supabase listPendingLearnerClassNames", error.message);
    return null;
  }

  const names: string[] = [];
  for (const row of data ?? []) {
    const record = row as { class_name?: unknown; role?: unknown };
    if (readPendingAccountRole(record.role)) continue;
    const className = readClassName(record.class_name);
    if (className) names.push(className);
  }
  return names;
}

async function readPendingGrantForSignIn(
  supabase: SupabaseClient,
  email: string,
): Promise<{
  slugs: string[];
  className: string | null;
  role: PendingAccountRole | null;
  teacherClasses: string[];
  trial: boolean;
} | null> {
  const normalized = normalizeGrantEmail(email);
  if (!normalized) return null;

  let { data, error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .select("level_access, class_name, role, teacher_classes, trial")
    .eq("email", normalized)
    .maybeSingle();

  if (error && isMissingPendingTeacherClassesColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("level_access, class_name, role")
      .eq("email", normalized)
      .maybeSingle();
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error && isMissingPendingRoleColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("level_access, class_name")
      .eq("email", normalized)
      .maybeSingle();
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error && isMissingPendingClassColumn(error.message)) {
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .select("level_access")
      .eq("email", normalized)
      .maybeSingle();
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    console.error("Supabase readPendingGrantForSignIn", error.message);
    return null;
  }
  if (!data) return null;
  const row = data as {
    level_access?: unknown;
    class_name?: unknown;
    role?: unknown;
    teacher_classes?: unknown;
    trial?: unknown;
  };
  const slugs = readLevelAccess(row.level_access);
  const className = readClassName(row.class_name);
  const role = readPendingAccountRole(row.role);
  const teacherClasses = role === "teacher" ? readTeacherClasses(row.teacher_classes) : [];
  const trial = row.trial === true;
  if (slugs.length === 0 && !className && !role && !trial) return null;
  return { slugs, className, role, teacherClasses, trial };
}

/** Role already stored for this email, or null when there is no pre-unlock row. */
export async function getPendingAccountRole(email: string): Promise<PendingAccountRole | null> {
  const supabase = getSupabaseAdmin();
  const normalized = normalizeGrantEmail(email);
  if (!supabase || !normalized) return null;

  const { data, error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .select("role")
    .eq("email", normalized)
    .maybeSingle();

  if (error) {
    if (isMissingPendingRoleColumn(error.message) || /does not exist|schema cache|could not find/i.test(error.message)) {
      return null;
    }
    console.error("Supabase getPendingAccountRole", error.message);
    return null;
  }
  return readPendingAccountRole((data as { role?: unknown } | null)?.role);
}

export async function upsertPendingLevelGrant(
  email: string,
  levelSlugs: readonly string[],
  className: string | null = null,
  role: PendingAccountRole | null = null,
  teacherClasses: readonly string[] = [],
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }
  const normalized = normalizeGrantEmail(email);
  if (!normalized) {
    throw new Error("Enter a valid email address.");
  }
  const storedClass = readClassName(className);
  const storedRole = readPendingAccountRole(role);
  const storedTeacherClasses = storedRole === "teacher" ? readTeacherClasses(teacherClasses) : [];
  if (levelSlugs.length === 0 && !storedClass && !storedRole) {
    await deletePendingLevelGrant(normalized);
    return;
  }

  const now = new Date().toISOString();
  let payload: Record<string, unknown> = {
    email: normalized,
    level_access: [...levelSlugs],
    class_name: storedClass,
    role: storedRole,
    teacher_classes: storedTeacherClasses,
    updated_at: now,
  };
  let { error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .upsert(payload, { onConflict: "email" });

  if (error && isMissingPendingTeacherClassesColumn(error.message)) {
    if (storedTeacherClasses.length > 0) {
      throw new Error(
        "Could not save these classes. Run supabase/pending_level_access.sql again to add teacher_classes.",
      );
    }
    const { teacher_classes: _classes, ...withoutClasses } = payload;
    payload = withoutClasses;
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .upsert(payload, { onConflict: "email" });
    error = fallback.error;
  }

  if (error && isMissingPendingRoleColumn(error.message)) {
    if (storedRole) {
      throw new Error(
        "Could not save this role. Run supabase/pending_level_access.sql again to add role.",
      );
    }
    const { role: _role, ...withoutRole } = payload;
    payload = withoutRole;
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .upsert(payload, { onConflict: "email" });
    error = fallback.error;
  }

  if (error && isMissingPendingClassColumn(error.message)) {
    if (storedClass) {
      throw new Error(
        "Could not save this class. Run supabase/pending_level_access.sql again to add class_name.",
      );
    }
    const { class_name: _className, ...withoutClass } = payload;
    const fallback = await supabase
      .from(PENDING_ACCESS_TABLE)
      .upsert(withoutClass, { onConflict: "email" });
    error = fallback.error;
  }

  if (error) {
    throw new Error(
      `Could not save this pre-unlock (${error.message}). Run supabase/pending_level_access.sql once.`,
    );
  }
}

export async function deletePendingLevelGrant(email: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }
  const normalized = normalizeGrantEmail(email);
  if (!normalized) {
    throw new Error("Enter a valid email address.");
  }

  const { error } = await supabase
    .from(PENDING_ACCESS_TABLE)
    .delete()
    .eq("email", normalized);

  if (error) {
    throw new Error(
      `Could not remove this pre-unlock (${error.message}). Run supabase/pending_level_access.sql once.`,
    );
  }
}

/** Best-effort. A failed delete is retried the next time this email signs in. */
async function forgetPendingLevelGrant(email: string): Promise<void> {
  try {
    await deletePendingLevelGrant(email);
  } catch (error) {
    console.error("Supabase forgetPendingLevelGrant", error);
  }
}

export async function getStoredUserEmail(userId: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from(TABLE)
    .select("email")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) return null;
  return typeof data.email === "string" ? data.email : null;
}

export async function setUserLevelAccess(
  userId: string,
  levelSlugs: readonly string[],
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }

  const { data, error } = await supabase
    .from(TABLE)
    .update({ level_access: [...levelSlugs] })
    .eq("user_id", userId)
    .select("user_id");

  if (error) {
    throw new Error(
      `Could not update level access (${error.message}). Run supabase/user_progress.sql once to add the level_access column.`,
    );
  }

  if (!data || data.length === 0) {
    throw new Error("This user has not signed in yet.");
  }
}

/** True when `level_access` contains the reserved interview slug. */
export const getUserInterviewAccess = cache(async (userId: string): Promise<boolean> => {
  const slugs = await getUserLevelAccess(userId);
  return hasInterviewAccess(slugs);
});

/** Leben-in-Deutschland workplace slugs from reserved `living-<workplace>` entries. */
export const getUserLivingAccess = cache(async (userId: string): Promise<string[]> => {
  const slugs = await getUserLevelAccess(userId);
  return livingAccessFrom(slugs);
});

const CLASS_NAME_MAX_LENGTH = 64;

/** Admin-only. Passing null clears the class. Learner progress writes leave this column alone. */
export async function setUserClass(
  userId: string,
  className: string | null,
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }

  const normalized = readClassName(className);
  if (normalized && normalized.length > CLASS_NAME_MAX_LENGTH) {
    throw new Error("Class names can be at most 64 characters.");
  }

  const { data, error } = await supabase
    .from(TABLE)
    .update({ class_name: normalized })
    .eq("user_id", userId)
    .select("user_id");

  if (error) {
    throw new Error(
      `Could not update class (${error.message}). Run supabase/user_progress.sql once to add the class_name column.`,
    );
  }

  if (!data || data.length === 0) {
    throw new Error("This user has not signed in yet.");
  }
}

/** True when this account may open the dashboard as staff. A missing column means no. */
export const getUserStaff = cache(async (userId: string): Promise<boolean> => {
  const flags = await getUserDashboardFlags(userId);
  return flags.staff;
});

export type DashboardFlags = {
  staff: boolean;
  teacher: boolean;
  /** Class labels, already cleaned. Empty when this person is not a teacher. */
  classes: string[];
};

/** Staff and teacher flags for one account. A missing column means that flag is off. */
export const getUserDashboardFlags = cache(async (userId: string): Promise<DashboardFlags> => {
  const empty: DashboardFlags = { staff: false, teacher: false, classes: [] };
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return empty;

  const withTeacher = await supabase
    .from(TABLE)
    .select("staff, teacher, teacher_classes")
    .eq("user_id", userId)
    .maybeSingle();
  if (!withTeacher.error && withTeacher.data) {
    const row = withTeacher.data as { staff?: unknown; teacher?: unknown; teacher_classes?: unknown };
    const teacher = row.teacher === true;
    return {
      staff: row.staff === true,
      teacher,
      classes: teacher ? readTeacherClasses(row.teacher_classes) : [],
    };
  }

  const staffOnly = await supabase.from(TABLE).select("staff").eq("user_id", userId).maybeSingle();
  if (staffOnly.error || !staffOnly.data) return empty;
  return { ...empty, staff: (staffOnly.data as { staff?: unknown }).staff === true };
});

/**
 * The admin-set class label for one learner, or null when they have none.
 * Shares one read with `getUserLevelAccess` in the same request.
 */
export const getUserClassName = cache(async (userId: string): Promise<string | null> => {
  if (!userId) return null;
  return (await getUserAccessRow(userId)).className;
});

/** Full admins only. Grants or removes staff dashboard access. */
export async function setUserStaff(userId: string, staff: boolean): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }

  const { data, error } = await supabase
    .from(TABLE)
    .update({ staff })
    .eq("user_id", userId)
    .select("user_id");

  if (error) {
    throw new Error(
      `Could not update staff access (${error.message}). Run supabase/user_progress.sql once to add the staff column.`,
    );
  }

  if (!data || data.length === 0) {
    throw new Error("This user has not signed in yet.");
  }
}

/** Full admins and staff. Grants or removes the teacher role and its classes. */
export async function setUserTeacher(
  userId: string,
  teacher: boolean,
  classes: readonly string[],
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error("Cloud progress store is not configured");
  }

  const nextClasses = teacher ? readTeacherClasses(classes) : [];
  const { data, error } = await supabase
    .from(TABLE)
    .update({ teacher, teacher_classes: nextClasses })
    .eq("user_id", userId)
    .select("user_id");

  if (error) {
    throw new Error(
      `Could not update teacher access (${error.message}). Run supabase/user_progress.sql once to add the teacher columns.`,
    );
  }

  if (!data || data.length === 0) {
    throw new Error("This user has not signed in yet.");
  }
}

export type AccountAccess = "active" | "revoked";

const ACCOUNT_ACCESS_TTL_MS = 60_000;
const accountAccessCache = new Map<string, { access: AccountAccess; expires: number }>();
const accountAccessInflight = new Map<string, Promise<AccountAccess>>();

function accountAccessKey(userId: string, authAtSeconds: number | undefined): string {
  return `${userId}\0${authAtSeconds ?? ""}`;
}

/** Drop a remembered check. The next request reads the tombstone again. */
function forgetAccountAccess(userId: string): void {
  const prefix = `${userId}\0`;
  for (const key of accountAccessCache.keys()) {
    if (key.startsWith(prefix)) accountAccessCache.delete(key);
  }
  for (const key of accountAccessInflight.keys()) {
    if (key.startsWith(prefix)) accountAccessInflight.delete(key);
  }
  void clearAccountAccessNote(userId);
}

function rememberAccountAccess(key: string, access: AccountAccess): number {
  const expires = Date.now() + ACCOUNT_ACCESS_TTL_MS;
  accountAccessCache.set(key, { access, expires });
  if (accountAccessCache.size > 400) {
    const now = Date.now();
    for (const [entryKey, entry] of accountAccessCache) {
      if (entry.expires <= now) accountAccessCache.delete(entryKey);
    }
  }
  return expires;
}

/**
 * Decides whether a session may still touch its account. A sign-in that
 * happened after the deletion clears the tombstone and starts from zero.
 * A minute of memory avoids reading the profile on every page and API call.
 * The same minute is also kept in the browser, so a different server can
 * skip the read. A new sign-in has a new timestamp, so it misses both and
 * can revive. The minute does not slide forward on later clicks.
 */
export async function resolveAccountAccess(
  userId: string,
  authAtSeconds: number | undefined,
): Promise<AccountAccess> {
  const noted = await readAccountAccessNote(userId, authAtSeconds);
  if (noted) return noted;

  const key = accountAccessKey(userId, authAtSeconds);
  const cached = accountAccessCache.get(key);
  if (cached && cached.expires > Date.now()) {
    void plantAccountAccessNote(userId, authAtSeconds, cached.access, cached.expires);
    return cached.access;
  }

  const pending = accountAccessInflight.get(key);
  if (pending) return pending;

  let request!: Promise<AccountAccess>;
  request = readAccountAccess(userId, authAtSeconds)
    .then((result) => {
      // A deletion dropped this attempt. Its answer is already stale.
      if (accountAccessInflight.get(key) !== request) return result.access;
      if (result.remember) {
        const expires = rememberAccountAccess(key, result.access);
        void plantAccountAccessNote(userId, authAtSeconds, result.access, expires);
      }
      return result.access;
    })
    .finally(() => {
      if (accountAccessInflight.get(key) === request) accountAccessInflight.delete(key);
    });
  accountAccessInflight.set(key, request);
  return request;
}

const ACCOUNT_ACCESS_COOKIE = "nanu_access";

type AccountAccessNote = {
  u: string;
  a: number | null;
  s: AccountAccess;
  e: number;
};

function accountAccessSecret(): string | null {
  const secret = process.env.AUTH_SECRET;
  return secret && secret.length > 0 ? secret : null;
}

function sealAccountAccessNote(note: AccountAccessNote, secret: string): string {
  const body = Buffer.from(JSON.stringify(note), "utf8").toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function openAccountAccessNote(value: string, secret: string, now: number): AccountAccessNote | null {
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const given = Buffer.from(mac);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<AccountAccessNote>;
    if (typeof parsed.u !== "string" || (parsed.s !== "active" && parsed.s !== "revoked")) return null;
    if (typeof parsed.e !== "number" || parsed.e <= now) return null;
    if (parsed.a !== null && typeof parsed.a !== "number") return null;
    return { u: parsed.u, a: parsed.a ?? null, s: parsed.s, e: parsed.e };
  } catch {
    return null;
  }
}

async function accountCookieJar() {
  try {
    const { cookies } = await import("next/headers");
    return await cookies();
  } catch {
    return null;
  }
}

async function readAccountAccessNote(
  userId: string,
  authAtSeconds: number | undefined,
): Promise<AccountAccess | null> {
  const secret = accountAccessSecret();
  if (!secret) return null;
  try {
    const jar = await accountCookieJar();
    const value = jar?.get(ACCOUNT_ACCESS_COOKIE)?.value;
    if (!value) return null;
    const note = openAccountAccessNote(value, secret, Date.now());
    if (!note || note.u !== userId || note.a !== (authAtSeconds ?? null)) return null;
    return note.s;
  } catch {
    return null;
  }
}

async function plantAccountAccessNote(
  userId: string,
  authAtSeconds: number | undefined,
  access: AccountAccess,
  expires: number,
): Promise<void> {
  const secret = accountAccessSecret();
  if (!secret) return;
  const now = Date.now();
  const maxAge = Math.ceil((expires - now) / 1000);
  if (maxAge < 1) return;
  try {
    const jar = await accountCookieJar();
    if (!jar) return;
    const current = jar.get(ACCOUNT_ACCESS_COOKIE)?.value;
    if (current) {
      const note = openAccountAccessNote(current, secret, now);
      const authAt = authAtSeconds ?? null;
      if (note && note.u === userId && note.a === authAt && note.s === access) return;
    }
    const value = sealAccountAccessNote(
      { u: userId, a: authAtSeconds ?? null, s: access, e: expires },
      secret,
    );
    jar.set(ACCOUNT_ACCESS_COOKIE, value, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge,
    });
  } catch {
    // A page render cannot always set a cookie. The next API call can.
  }
}

async function clearAccountAccessNote(userId: string): Promise<void> {
  const secret = accountAccessSecret();
  if (!secret) return;
  try {
    const jar = await accountCookieJar();
    if (!jar) return;
    const value = jar.get(ACCOUNT_ACCESS_COOKIE)?.value;
    if (!value) return;
    const note = openAccountAccessNote(value, secret, Date.now());
    if (!note || note.u !== userId) return;
    jar.delete(ACCOUNT_ACCESS_COOKIE);
  } catch {
    // The note expires on its own within a minute.
  }
}

async function readAccountAccess(
  userId: string,
  authAtSeconds: number | undefined,
): Promise<{ access: AccountAccess; remember: boolean }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { access: "active", remember: false };

  const { data, error } = await supabase
    .from(TABLE)
    .select("deleted_at, revoked_before")
    .eq("user_id", userId)
    .maybeSingle();

  // Pre-migration tables have neither column; keep the app usable.
  // A failed read is not remembered, so the next request tries again.
  if (error) return { access: "active", remember: false };

  const row = data as {
    deleted_at?: string | null;
    revoked_before?: string | null;
  } | null;
  if (!row) return { access: "active", remember: true };

  const revokedMs = row.revoked_before
    ? new Date(row.revoked_before).getTime()
    : Number.NaN;
  if (!Number.isNaN(revokedMs)) {
    const authMs = (authAtSeconds ?? 0) * 1000;
    // The cutoff outlives the tombstone, so other devices still holding a
    // pre-deletion session can never resurrect the old progress.
    if (authMs <= revokedMs) return { access: "revoked", remember: true };
  }

  if (!row.deleted_at) return { access: "active", remember: true };

  const { error: reviveError } = await supabase
    .from(TABLE)
    .update({
      data: structuredClone(DEFAULT_PROGRESS),
      updated_at: new Date().toISOString(),
      email: null,
      name: null,
      last_login_at: null,
      deleted_at: null,
    })
    .eq("user_id", userId);

  if (reviveError) {
    console.error("Supabase resolveAccountAccess revive", reviveError.message);
    return { access: "revoked", remember: false };
  }

  return { access: "active", remember: true };
}

function emptyStudentRuns(status: StudentRunsPage["status"]): StudentRunsPage {
  return { status, runs: [], total: 0, passed: 0, failed: 0 };
}

function throwIfListeningSchemaMissing(message: string): void {
  if (isListeningSchemaMissing(message)) throw new ListeningSchemaError(message);
}

async function deleteUserListeningRuns(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from(RUNS_TABLE).delete().eq("user_id", userId);
  if (!error || isListeningSchemaMissing(error.message)) return;
  throw new Error(`Could not delete listening runs (${error.message}).`);
}

/**
 * Remove finished listening parts, and the XP rows that point at them.
 * `lessonKeys` of `"all"` clears every run for the student.
 */
export async function deleteListeningRunsForLessons(
  userId: string,
  lessonKeys: "all" | readonly string[],
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Progress store is not configured");
  if (lessonKeys !== "all" && lessonKeys.length === 0) return;

  const xp = supabase.from(XP_TABLE).delete().eq("user_id", userId);
  const xpQuery = lessonKeys === "all" ? xp : xp.in("lesson_key", [...lessonKeys]);
  const xpResult = await xpQuery;
  if (xpResult.error && !isXpSchemaMissing(xpResult.error.message)) {
    throw new Error(`Could not delete XP (${xpResult.error.message}).`);
  }
  await deleteUserJumpXp(supabase, userId, lessonKeys);
  await deleteUserJumpRuns(supabase, userId, lessonKeys);

  const runs = supabase.from(RUNS_TABLE).delete().eq("user_id", userId);
  const runsQuery = lessonKeys === "all" ? runs : runs.in("lesson_key", [...lessonKeys]);
  const runsResult = await runsQuery;
  if (runsResult.error && !isListeningSchemaMissing(runsResult.error.message)) {
    throw new Error(`Could not delete listening runs (${runsResult.error.message}).`);
  }
}

async function deleteUserXpAwards(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await supabase.from(XP_TABLE).delete().eq("user_id", userId);
  if (!error || isXpSchemaMissing(error.message)) {
    await deleteUserStudyXp(supabase, userId, "all");
    await deleteUserJumpXp(supabase, userId, "all");
    await deleteUserGrammarWorldXp(supabase, userId);
    return;
  }
  throw new Error(`Could not delete XP (${error.message}).`);
}

async function deleteUserStudyXp(
  supabase: SupabaseClient,
  userId: string,
  lessonKeys: "all" | readonly string[],
): Promise<void> {
  if (lessonKeys !== "all" && lessonKeys.length === 0) return;
  const query = supabase.from("study_xp_awards").delete().eq("user_id", userId);
  const scoped = lessonKeys === "all" ? query : query.in("lesson_key", [...lessonKeys]);
  const { error } = await scoped;
  if (!error || isStudyXpSchemaMissing(error.message)) return;
  throw new Error(`Could not delete study XP (${error.message}).`);
}

async function deleteUserGrammarWorldXp(supabase: SupabaseClient, userId: string): Promise<void> {
  const { error } = await supabase.from("grammar_world_awards").delete().eq("user_id", userId);
  if (!error || isGrammarWorldSchemaMissing(error.message)) return;
  throw new Error(`Could not delete grammar world XP (${error.message}).`);
}

/** Jump XP goes with practice: a Lektion cleared of practice can be skipped, and paid, again. */
async function deleteUserJumpXp(
  supabase: SupabaseClient,
  userId: string,
  lessonKeys: "all" | readonly string[],
): Promise<void> {
  if (lessonKeys !== "all" && lessonKeys.length === 0) return;
  const query = supabase.from(JUMP_XP_TABLE).delete().eq("user_id", userId);
  const scoped = lessonKeys === "all" ? query : query.in("lesson_key", [...lessonKeys]);
  const { error } = await scoped;
  if (!error || isJumpXpSchemaMissing(error.message)) return;
  throw new Error(`Could not delete jump XP (${error.message}).`);
}

async function deleteUserJumpRuns(
  supabase: SupabaseClient,
  userId: string,
  lessonKeys: "all" | readonly string[],
): Promise<void> {
  if (lessonKeys !== "all" && lessonKeys.length === 0) return;
  const query = supabase.from(JUMP_RUNS_TABLE).delete().eq("user_id", userId);
  const scoped = lessonKeys === "all" ? query : query.in("lesson_key", [...lessonKeys]);
  const { error } = await scoped;
  if (!error || isJumpRunsSchemaMissing(error.message)) return;
  throw new Error(`Could not delete jump tests (${error.message}).`);
}

/** Remove study XP for the lessons an admin just cleared. */
export async function deleteStudyXpForLessons(
  userId: string,
  lessonKeys: "all" | readonly string[],
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Progress store is not configured");
  await deleteUserStudyXp(supabase, userId, lessonKeys);
}

/** Insert one finished part. A repeated id is ignored so a retry does not double-count. */
export async function insertListeningRun(
  userId: string,
  input: ListeningRunInput,
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Progress store is not configured");

  const runRow = (withCards: boolean) => ({
    id: input.id,
    user_id: userId,
    lesson_key: input.lessonKey,
    part_number: input.partNumber,
    part_count: input.partCount,
    outcome: input.outcome,
    accuracy: input.accuracy,
    answered_count: input.answeredCount,
    clip_count: input.clipCount,
    elapsed_ms: input.elapsedMs,
    ...(withCards && input.cardCount != null ? { card_count: input.cardCount } : {}),
  });

  let { data, error } = await supabase
    .from(RUNS_TABLE)
    .upsert(runRow(true), { onConflict: "id", ignoreDuplicates: true })
    .select("id");
  if (error && schemaObjectMissing(error.message, "card_count")) {
    ({ data, error } = await supabase
      .from(RUNS_TABLE)
      .upsert(runRow(false), { onConflict: "id", ignoreDuplicates: true })
      .select("id"));
  }

  if (error) {
    throwIfListeningSchemaMissing(error.message);
    throw new Error(`Supabase insertListeningRun: ${error.message}`);
  }
  if (!data || data.length === 0 || input.clips.length === 0) return;

  const clipRows = (withKinds: boolean, withAnswers: boolean) =>
    input.clips.map((clip, position) => ({
      run_id: input.id,
      user_id: userId,
      lesson_key: input.lessonKey,
      clip_id: clip.clipId,
      passed: clip.passed,
      missed: clip.missed,
      position,
      ...(withKinds ? { missed_kinds: clip.missed ? (clip.missedKinds ?? []) : [] } : {}),
      ...(withAnswers ? { missed_answers: clip.missed ? (clip.missedAnswers ?? {}) : {} } : {}),
    }));

  let { error: clipError } = await supabase.from(CLIPS_TABLE).insert(clipRows(true, true));
  if (clipError && schemaObjectMissing(clipError.message, "missed_answers")) {
    ({ error: clipError } = await supabase.from(CLIPS_TABLE).insert(clipRows(true, false)));
  }
  if (clipError && schemaObjectMissing(clipError.message, "missed_kinds")) {
    ({ error: clipError } = await supabase.from(CLIPS_TABLE).insert(clipRows(false, false)));
  }
  if (!clipError) return;

  const { error: rollbackError } = await supabase.from(RUNS_TABLE).delete().eq("id", input.id);
  if (rollbackError) {
    console.error("Supabase insertListeningRun rollback", rollbackError.message);
  }
  throwIfListeningSchemaMissing(clipError.message);
  throw new Error(`Supabase insertListeningRun clips: ${clipError.message}`);
}

type ListeningRunWindow = { fromIso: string; toIso: string };

function applyRunWindow<T extends { gte: (column: string, value: string) => T; lt: (column: string, value: string) => T }>(
  query: T,
  window: ListeningRunWindow | null,
): T {
  if (!window) return query;
  return query.gte("created_at", window.fromIso).lt("created_at", window.toIso);
}

async function countListeningRuns(
  supabase: SupabaseClient,
  userId: string,
  outcome?: ListeningRunInput["outcome"],
  window: ListeningRunWindow | null = null,
): Promise<number> {
  let query = supabase
    .from(RUNS_TABLE)
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  query = applyRunWindow(query, window);
  if (outcome) query = query.eq("outcome", outcome);
  const { count, error } = await query;
  if (error) {
    throwIfListeningSchemaMissing(error.message);
    throw new Error(error.message);
  }
  return count ?? 0;
}

export async function listStudentListeningRuns(
  userId: string,
  offset = 0,
  window: ListeningRunWindow | null = null,
): Promise<StudentRunsPage> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return emptyStudentRuns("error");

  const start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, 10_000) : 0;
  try {
    const studentRunsSelect = (columns: string) =>
      applyRunWindow(
        supabase
          .from(RUNS_TABLE)
          .select(columns)
          .eq("user_id", userId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false }),
        window,
      ).range(start, start + STUDENT_RUN_PAGE - 1);

    const runColumns =
      "id, lesson_key, part_number, part_count, outcome, accuracy, answered_count, clip_count, elapsed_ms, created_at";
    const selectRuns = (withCards: boolean, withKinds: boolean, withAnswers: boolean) =>
      studentRunsSelect(
        `${withCards ? `${runColumns}, card_count` : runColumns}, clip_results(clip_id, passed, missed, position${
          withKinds ? ", missed_kinds" : ""
        }${withAnswers ? ", missed_answers" : ""})`,
      );

    let withCards = true;
    let withKinds = true;
    let withAnswers = true;
    let list = await selectRuns(withCards, withKinds, withAnswers);
    if (list.error && schemaObjectMissing(list.error.message, "card_count")) {
      withCards = false;
      list = await selectRuns(withCards, withKinds, withAnswers);
    }
    if (list.error && schemaObjectMissing(list.error.message, "missed_answers")) {
      withAnswers = false;
      list = await selectRuns(withCards, withKinds, withAnswers);
    }
    if (list.error && schemaObjectMissing(list.error.message, "missed_kinds")) {
      withKinds = false;
      list = await selectRuns(withCards, withKinds, withAnswers);
    }

    if (list.error) {
      if (isListeningSchemaMissing(list.error.message)) return emptyStudentRuns("missing");
      console.error("Supabase listStudentListeningRuns", list.error.message);
      return emptyStudentRuns("error");
    }

    const [total, passed, failed] = await Promise.all([
      countListeningRuns(supabase, userId, undefined, window),
      countListeningRuns(supabase, userId, "success", window),
      countListeningRuns(supabase, userId, "fail", window),
    ]);
    const runs = (list.data ?? [])
      .map((row) => storedListeningRunFromRow(row))
      .filter((run): run is StoredListeningRun => run != null);
    return { status: "ready", runs, total, passed, failed };
  } catch (error) {
    if (error instanceof ListeningSchemaError) return emptyStudentRuns("missing");
    const message = error instanceof Error ? error.message : "read failed";
    if (isListeningSchemaMissing(message)) return emptyStudentRuns("missing");
    console.error("Supabase listStudentListeningRuns", message);
    return emptyStudentRuns("error");
  }
}

export type LessonStartSignalRow = {
  lessonKey: string;
  studiedAt: string | null;
  listeningStartedAt: string | null;
};

/**
 * Earliest studied-clip time and earliest listening-part start per lesson.
 * A lesson whose clips all share one timestamp has no studied time: that is
 * one batch write. A missing table leaves that side empty.
 */
export async function listLessonStartSignals(userId: string): Promise<LessonStartSignalRow[]> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return [];

  const studied = new Map<string, { min: string; max: string; count: number }>();
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("studied_clips")
      .select("lesson_key, first_studied_at")
      .eq("user_id", userId)
      .order("lesson_key", { ascending: true })
      .order("first_studied_at", { ascending: true })
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (!schemaObjectMissing(error.message, "studied_clips")) {
        console.error("Supabase listLessonStartSignals studied_clips", error.message);
      }
      break;
    }
    const page = (data ?? []) as { lesson_key?: unknown; first_studied_at?: unknown }[];
    for (const row of page) {
      if (typeof row.lesson_key !== "string" || typeof row.first_studied_at !== "string") continue;
      const current = studied.get(row.lesson_key);
      if (!current) {
        studied.set(row.lesson_key, {
          min: row.first_studied_at,
          max: row.first_studied_at,
          count: 1,
        });
      } else {
        current.count += 1;
        if (row.first_studied_at < current.min) current.min = row.first_studied_at;
        if (row.first_studied_at > current.max) current.max = row.first_studied_at;
      }
    }
    if (page.length < LIST_PAGE_SIZE) break;
    from += LIST_PAGE_SIZE;
  }

  const listening = new Map<string, string>();
  from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(RUNS_TABLE)
      .select("lesson_key, elapsed_ms, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (!isListeningSchemaMissing(error.message)) {
        console.error("Supabase listLessonStartSignals listening_runs", error.message);
      }
      break;
    }
    const page = (data ?? []) as {
      lesson_key?: unknown;
      elapsed_ms?: unknown;
      created_at?: unknown;
    }[];
    for (const row of page) {
      if (typeof row.lesson_key !== "string" || typeof row.created_at !== "string") continue;
      const elapsed = typeof row.elapsed_ms === "number" ? row.elapsed_ms : Number(row.elapsed_ms);
      const createdMs = Date.parse(row.created_at);
      if (!Number.isFinite(elapsed) || elapsed < 0 || !Number.isFinite(createdMs)) continue;
      const startedAt = new Date(createdMs - elapsed).toISOString();
      const current = listening.get(row.lesson_key);
      if (!current || startedAt < current) listening.set(row.lesson_key, startedAt);
    }
    if (page.length < LIST_PAGE_SIZE) break;
    from += LIST_PAGE_SIZE;
  }

  const keys = new Set([...studied.keys(), ...listening.keys()]);
  return [...keys].map((lessonKey) => {
    const clip = studied.get(lessonKey);
    const uniform = clip != null && clip.count > 1 && clip.min === clip.max;
    return {
      lessonKey,
      studiedAt: clip && !uniform ? clip.min : null,
      listeningStartedAt: listening.get(lessonKey) ?? null,
    };
  });
}

/**
 * Log one jump test attempt. A finished attempt replaces the quit row a
 * closing tab may have sent first; a quit never replaces a finished one.
 * A missing table is ignored so the jump itself still works.
 */
export async function insertJumpRun(userId: string, run: JumpRun): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  const row = {
    id: run.id,
    user_id: userId,
    lesson_key: run.lessonKey,
    outcome: run.outcome,
    card_count: run.cardCount,
    answered_count: run.answeredCount,
    mistakes: run.mistakes,
    accuracy: run.accuracy,
    elapsed_ms: run.elapsedMs,
    cards: run.cards,
  };
  const inserted = await supabase
    .from(JUMP_RUNS_TABLE)
    .upsert(row, { onConflict: "id", ignoreDuplicates: true })
    .select("id");
  let error = inserted.error;
  if (!error && (inserted.data ?? []).length === 0 && run.outcome !== "quit") {
    ({ error } = await supabase
      .from(JUMP_RUNS_TABLE)
      .update({ ...row, created_at: new Date().toISOString() })
      .eq("id", run.id)
      .eq("user_id", userId)
      .eq("outcome", "quit"));
  }
  if (error && !isJumpRunsSchemaMissing(error.message)) {
    console.error("Supabase insertJumpRun", error.message);
  }
}

async function countJumpRuns(
  supabase: SupabaseClient,
  userId: string,
  outcome: JumpRunOutcome | undefined,
  window: ListeningRunWindow | null,
): Promise<number> {
  let query = supabase
    .from(JUMP_RUNS_TABLE)
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  query = applyRunWindow(query, window);
  if (outcome) query = query.eq("outcome", outcome);
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

function emptyJumpRuns(status: StudentJumpRunsPage["status"]): StudentJumpRunsPage {
  return { status, runs: [], total: 0, passed: 0, failed: 0, quit: 0 };
}

export async function listStudentJumpRuns(
  userId: string,
  offset = 0,
  window: ListeningRunWindow | null = null,
): Promise<StudentJumpRunsPage> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return emptyJumpRuns("error");

  const start = Number.isInteger(offset) && offset > 0 ? Math.min(offset, 10_000) : 0;
  try {
    const list = await applyRunWindow(
      supabase
        .from(JUMP_RUNS_TABLE)
        .select(
          "id, lesson_key, outcome, card_count, answered_count, mistakes, accuracy, elapsed_ms, cards, created_at",
        )
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false }),
      window,
    ).range(start, start + STUDENT_RUN_PAGE - 1);
    if (list.error) throw new Error(list.error.message);

    const [total, passed, failed, quit] = await Promise.all([
      countJumpRuns(supabase, userId, undefined, window),
      countJumpRuns(supabase, userId, "success", window),
      countJumpRuns(supabase, userId, "fail", window),
      countJumpRuns(supabase, userId, "quit", window),
    ]);
    const runs = (list.data ?? [])
      .map((row) => storedJumpRunFromRow(row))
      .filter((run): run is StoredJumpRun => run != null);
    return { status: "ready", runs, total, passed, failed, quit };
  } catch (error) {
    const message = error instanceof Error ? error.message : "read failed";
    if (isJumpRunsSchemaMissing(message)) return emptyJumpRuns("missing");
    console.error("Supabase listStudentJumpRuns", message);
    return emptyJumpRuns("error");
  }
}

export async function listClipOutcomeTotals(): Promise<ClipStatsRead> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { status: "error", rows: [] };

  const { data, error } = await supabase.rpc(TOTALS_RPC);
  if (error) {
    if (isListeningSchemaMissing(error.message)) return { status: "missing", rows: [] };
    console.error("Supabase listClipOutcomeTotals", error.message);
    return { status: "error", rows: [] };
  }

  const rows = (Array.isArray(data) ? data : [])
    .map((row) => clipOutcomeTotalFromRow(row))
    .filter((row): row is ClipOutcomeTotal => row != null);
  return { status: "ready", rows };
}

/**
 * Finished practice parts whose `created_at` is in `[fromIso, toIso)`, for the
 * given students. `runs` counts a whole lesson: the last part passed.
 */
export async function countAdminPracticeParts(
  fromIso: string,
  toIso: string,
  learnerIds: ReadonlySet<string>,
): Promise<{
  ready: boolean;
  parts: number;
  runs: number;
  passedByUser: Record<string, number>;
  partsByUser: Record<string, number>;
}> {
  const supabase = getSupabaseAdmin();
  const passedByUser: Record<string, number> = {};
  const partsByUser: Record<string, number> = {};
  if (!supabase) return { ready: false, parts: 0, runs: 0, passedByUser, partsByUser };
  if (learnerIds.size === 0) {
    return { ready: true, parts: 0, runs: 0, passedByUser, partsByUser };
  }

  const counted = await readPracticePartCounts(supabase, fromIso, toIso, learnerIds);
  if (counted) return counted;

  let parts = 0;
  let runs = 0;
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(RUNS_TABLE)
      .select("user_id, outcome, part_number, part_count")
      .gte("created_at", fromIso)
      .lt("created_at", toIso)
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (!isListeningSchemaMissing(error.message)) {
        console.error("Supabase countAdminPracticeParts", error.message);
      }
      return { ready: false, parts: 0, runs: 0, passedByUser, partsByUser };
    }
    const page = (data ?? []) as {
      user_id?: unknown;
      outcome?: unknown;
      part_number?: unknown;
      part_count?: unknown;
    }[];
    for (const row of page) {
      if (typeof row.user_id !== "string" || !learnerIds.has(row.user_id)) continue;
      parts += 1;
      partsByUser[row.user_id] = (partsByUser[row.user_id] ?? 0) + 1;
      if (row.outcome !== "success") continue;
      passedByUser[row.user_id] = (passedByUser[row.user_id] ?? 0) + 1;
      if (
        typeof row.part_number === "number" &&
        row.part_number === row.part_count
      ) {
        runs += 1;
      }
    }
    if (page.length < LIST_PAGE_SIZE) {
      return { ready: true, parts, runs, passedByUser, partsByUser };
    }
    from += LIST_PAGE_SIZE;
  }
}

/** One ended practice part: passed, or out of hearts. */
export type AdminPracticePartEvent = {
  userId: string;
  lessonKey: string;
  partNumber: number;
  passed: boolean;
  at: string;
};

/** Every practice part these students ever ended, oldest first. */
export async function listAdminPracticePartEvents(
  learnerIds: ReadonlySet<string>,
): Promise<{ ready: boolean; events: AdminPracticePartEvent[] }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { ready: false, events: [] };
  if (learnerIds.size === 0) return { ready: true, events: [] };

  const events: AdminPracticePartEvent[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(RUNS_TABLE)
      .select("user_id, lesson_key, part_number, outcome, created_at")
      .order("created_at")
      .order("id")
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (!isListeningSchemaMissing(error.message)) {
        console.error("Supabase listAdminPracticePartEvents", error.message);
      }
      return { ready: false, events: [] };
    }
    const page = (data ?? []) as {
      user_id?: unknown;
      lesson_key?: unknown;
      part_number?: unknown;
      outcome?: unknown;
      created_at?: unknown;
    }[];
    for (const row of page) {
      if (typeof row.user_id !== "string" || !learnerIds.has(row.user_id)) continue;
      if (typeof row.lesson_key !== "string" || typeof row.created_at !== "string") continue;
      if (typeof row.part_number !== "number") continue;
      events.push({
        userId: row.user_id,
        lessonKey: row.lesson_key,
        partNumber: row.part_number,
        passed: row.outcome === "success",
        at: row.created_at,
      });
    }
    if (page.length < LIST_PAGE_SIZE) return { ready: true, events };
    from += LIST_PAGE_SIZE;
  }
}

export type AdminContinuationRead =
  | { status: "ready"; data: unknown }
  /** `admin_continuation_source` is not in the database yet. */
  | { status: "setup" }
  | { status: "error" };

/**
 * One JSON document with a short row per student, for the Continuation tab.
 * Postgres reduces the part history, so no part rows are sent. About 0.4 KB
 * per student. Call it through the daily cache in admin-list-cache.ts.
 */
export async function readAdminContinuationSource(
  levelSlugs: readonly string[],
): Promise<AdminContinuationRead> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { status: "error" };
  const { data, error } = await supabase.rpc("admin_continuation_source", {
    p_levels: [...levelSlugs],
    p_admin_emails: ADMIN_EMAILS.map((email) => email.trim().toLowerCase()),
  });
  if (!error) return { status: "ready", data };
  if (schemaObjectMissing(error.message, "admin_continuation_source")) return { status: "setup" };
  console.error("Supabase admin_continuation_source", error.message);
  return { status: "error" };
}

/** Every practice part in the window, with when it was finished. */
export async function listAdminPracticePartStamps(
  fromIso: string,
  toIso: string,
  learnerIds: ReadonlySet<string>,
): Promise<{ ready: boolean; stamps: { userId: string; at: string }[] }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { ready: false, stamps: [] };
  if (learnerIds.size === 0) return { ready: true, stamps: [] };

  const stamps: { userId: string; at: string }[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(RUNS_TABLE)
      .select("user_id, created_at")
      .gte("created_at", fromIso)
      .lt("created_at", toIso)
      .order("id")
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (!isListeningSchemaMissing(error.message)) {
        console.error("Supabase listAdminPracticePartStamps", error.message);
      }
      return { ready: false, stamps: [] };
    }
    const page = (data ?? []) as { user_id?: unknown; created_at?: unknown }[];
    for (const row of page) {
      if (typeof row.user_id !== "string" || !learnerIds.has(row.user_id)) continue;
      if (typeof row.created_at !== "string") continue;
      stamps.push({ userId: row.user_id, at: row.created_at });
    }
    if (page.length < LIST_PAGE_SIZE) return { ready: true, stamps };
    from += LIST_PAGE_SIZE;
  }
}

export async function listAdminListeningRuns(): Promise<{
  status: ListeningReadStatus;
  rows: AdminListeningRunRecord[];
}> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { status: "error", rows: [] };

  const rows: AdminListeningRunRecord[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from(RUNS_TABLE)
      .select(
        "id, user_id, lesson_key, part_number, part_count, outcome, accuracy, answered_count, clip_count, elapsed_ms, created_at",
      )
      .order("created_at", { ascending: false })
      .range(from, from + LIST_PAGE_SIZE - 1);
    if (error) {
      if (isListeningSchemaMissing(error.message)) return { status: "missing", rows: [] };
      console.error("Supabase listAdminListeningRuns", error.message);
      return { status: "error", rows: [] };
    }
    const page = (data ?? []) as unknown[];
    for (const raw of page) {
      const run = adminListeningRunFromRow(raw);
      if (run) rows.push(run);
    }
    if (page.length < LIST_PAGE_SIZE) return { status: "ready", rows };
    from += LIST_PAGE_SIZE;
  }
}

const MISS_ID_CHUNK = 100;

/**
 * Missed clip ids for the given runs, in clip order. One follow-up for the
 * parts already on the page, not every clip of every historical run.
 */
export async function listAdminMissedClipIds(
  runIds: readonly string[],
): Promise<Record<string, string[]>> {
  const supabase = getSupabaseAdmin();
  const missed: Record<string, string[]> = {};
  if (!supabase || runIds.length === 0) return missed;

  for (let index = 0; index < runIds.length; index += MISS_ID_CHUNK) {
    const chunk = runIds.slice(index, index + MISS_ID_CHUNK);
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from(CLIPS_TABLE)
        .select("run_id, clip_id, position")
        .eq("missed", true)
        .in("run_id", chunk)
        .order("run_id", { ascending: true })
        .order("position", { ascending: true })
        .range(from, from + LIST_PAGE_SIZE - 1);
      if (error) {
        if (!isListeningSchemaMissing(error.message)) {
          console.error("Supabase listAdminMissedClipIds", error.message);
        }
        return missed;
      }
      const page = (data ?? []) as { run_id?: unknown; clip_id?: unknown }[];
      for (const row of page) {
        if (typeof row.run_id !== "string" || typeof row.clip_id !== "string") continue;
        const list = missed[row.run_id] ?? [];
        list.push(row.clip_id);
        missed[row.run_id] = list;
      }
      if (page.length < LIST_PAGE_SIZE) break;
      from += LIST_PAGE_SIZE;
    }
  }
  return missed;
}

export type AdminStoreProbeStatus = "ok" | "missing" | "error" | "skipped";

export type AdminStoreProbe = {
  id: string;
  label: string;
  sqlFile: string;
  /** Missing tables fail Health. Missing columns that the app already degrades around warn. */
  severity: "fail" | "warn";
  status: AdminStoreProbeStatus;
  detail: string;
};

type StoreProbeSpec = {
  id: string;
  label: string;
  sqlFile: string;
  severity: "fail" | "warn";
  kind: "table" | "column" | "rpc";
  table?: string;
  column?: string;
  rpc?: string;
  dependsOn?: string;
};

const STORE_PROBE_SPECS: readonly StoreProbeSpec[] = [
  {
    id: "user_progress",
    label: "user_progress",
    sqlFile: "supabase/user_progress.sql",
    severity: "fail",
    kind: "table",
    table: TABLE,
    column: "user_id",
  },
  {
    id: "user_progress.image",
    label: "user_progress.image",
    sqlFile: "supabase/user_progress.sql",
    severity: "warn",
    kind: "column",
    table: TABLE,
    column: "image",
    dependsOn: "user_progress",
  },
  {
    id: "listening_runs",
    label: "listening_runs",
    sqlFile: "supabase/listening_runs.sql",
    severity: "fail",
    kind: "table",
    table: RUNS_TABLE,
    column: "id",
  },
  {
    id: "listening_runs.card_count",
    label: "listening_runs.card_count",
    sqlFile: "supabase/clip_result_kinds.sql",
    severity: "warn",
    kind: "column",
    table: RUNS_TABLE,
    column: "card_count",
    dependsOn: "listening_runs",
  },
  {
    id: "clip_results",
    label: "clip_results",
    sqlFile: "supabase/listening_runs.sql",
    severity: "fail",
    kind: "table",
    table: CLIPS_TABLE,
    column: "id",
  },
  {
    id: "clip_results.missed_kinds",
    label: "clip_results.missed_kinds",
    sqlFile: "supabase/clip_result_kinds.sql",
    severity: "warn",
    kind: "column",
    table: CLIPS_TABLE,
    column: "missed_kinds",
    dependsOn: "clip_results",
  },
  {
    id: "clip_results.missed_answers",
    label: "clip_results.missed_answers",
    sqlFile: "supabase/clip_result_answers.sql",
    severity: "warn",
    kind: "column",
    table: CLIPS_TABLE,
    column: "missed_answers",
    dependsOn: "clip_results",
  },
  {
    id: "clip_outcome_totals",
    label: "clip_outcome_totals()",
    sqlFile: "supabase/listening_runs.sql",
    severity: "fail",
    kind: "rpc",
    rpc: TOTALS_RPC,
    dependsOn: "clip_results",
  },
  {
    id: "xp_awards",
    label: "xp_awards",
    sqlFile: "supabase/xp_awards.sql",
    severity: "fail",
    kind: "table",
    table: XP_TABLE,
    column: "run_id",
  },
  {
    id: "study_xp_awards",
    label: "study_xp_awards",
    sqlFile: "supabase/study_xp_awards.sql",
    severity: "warn",
    kind: "table",
    table: "study_xp_awards",
    column: "id",
  },
  {
    id: "lesson_jump_awards",
    label: "lesson_jump_awards",
    sqlFile: "supabase/lesson_jump_awards.sql",
    severity: "warn",
    kind: "table",
    table: "lesson_jump_awards",
    column: "id",
  },
  {
    id: "grammar_world_awards",
    label: "grammar_world_awards",
    sqlFile: "supabase/grammar_world_awards.sql",
    severity: "warn",
    kind: "table",
    table: "grammar_world_awards",
    column: "id",
  },
  {
    id: "grammar_world_runs",
    label: "grammar_world_runs",
    sqlFile: "supabase/grammar_world_runs.sql",
    severity: "warn",
    kind: "table",
    table: "grammar_world_runs",
    column: "id",
  },
  {
    id: "grammar_world_cards",
    label: "grammar_world_cards",
    sqlFile: "supabase/grammar_world_runs.sql",
    severity: "warn",
    kind: "table",
    table: "grammar_world_cards",
    column: "id",
  },
  {
    id: "grammar_world_starts",
    label: "grammar_world_starts",
    sqlFile: "supabase/grammar_world_runs.sql",
    severity: "warn",
    kind: "table",
    table: "grammar_world_starts",
    column: "id",
  },
  {
    id: "studied_clips",
    label: "studied_clips",
    sqlFile: "supabase/studied_clips.sql",
    severity: "fail",
    kind: "table",
    table: "studied_clips",
    column: "user_id",
  },
  {
    id: "duels",
    label: "duels",
    sqlFile: "supabase/duels.sql",
    severity: "fail",
    kind: "table",
    table: "duels",
    column: "id",
  },
  {
    id: "duels.expired",
    label: "duels.expired",
    sqlFile: "supabase/duels.sql",
    severity: "warn",
    kind: "column",
    table: "duels",
    column: "expired",
    dependsOn: "duels",
  },
  {
    id: "duel_clips",
    label: "duel_clips",
    sqlFile: "supabase/duels.sql",
    severity: "fail",
    kind: "table",
    table: "duel_clips",
    column: "duel_id",
  },
  {
    id: "duel_plays",
    label: "duel_plays",
    sqlFile: "supabase/duels.sql",
    severity: "fail",
    kind: "table",
    table: "duel_plays",
    column: "duel_id",
  },
  {
    id: "duel_xp_awards",
    label: "duel_xp_awards",
    sqlFile: "supabase/duels.sql",
    severity: "fail",
    kind: "table",
    table: "duel_xp_awards",
    column: "duel_id",
  },
  {
    id: "duel_match_failures",
    label: "duel_match_failures",
    sqlFile: "supabase/duel_match_failures.sql",
    severity: "warn",
    kind: "table",
    table: "duel_match_failures",
    column: "id",
  },
  {
    id: "ui_clicks",
    label: "ui_clicks",
    sqlFile: "supabase/ui_clicks.sql",
    severity: "warn",
    kind: "table",
    table: CLICKS_TABLE,
    column: "user_id",
  },
  {
    id: "push_subscriptions",
    label: "push_subscriptions",
    sqlFile: "supabase/push_subscriptions.sql",
    severity: "warn",
    kind: "table",
    table: "push_subscriptions",
    column: "endpoint",
  },
  {
    id: "push_reminders",
    label: "push_reminders",
    sqlFile: "supabase/push_subscriptions.sql",
    severity: "warn",
    kind: "table",
    table: "push_reminders",
    column: "user_id",
  },
  {
    id: "practice_part_starts",
    label: "practice_part_starts",
    sqlFile: "supabase/part_difficulty.sql",
    severity: "warn",
    kind: "table",
    table: "practice_part_starts",
    column: "id",
  },
  {
    id: "difficulty_cohorts",
    label: "difficulty_cohorts",
    sqlFile: "supabase/part_difficulty.sql",
    severity: "warn",
    kind: "table",
    table: "difficulty_cohorts",
    column: "id",
  },
  {
    id: "part_changes",
    label: "part_changes",
    sqlFile: "supabase/part_difficulty.sql",
    severity: "warn",
    kind: "table",
    table: "part_changes",
    column: "id",
  },
];

const loggedMissingRoutine = new Set<string>();

function routineMissing(message: string): boolean {
  return /does not exist|schema cache|could not find/i.test(message);
}

function noteMissingRoutine(name: string, message: string): void {
  if (loggedMissingRoutine.has(name)) return;
  loggedMissingRoutine.add(name);
  console.error(
    `${name}() unavailable, reading rows instead. Re-run supabase/admin_progress_reads.sql.`,
    message,
  );
}

async function readPracticePartCounts(
  supabase: SupabaseClient,
  fromIso: string,
  toIso: string,
  learnerIds: ReadonlySet<string>,
): Promise<{
  ready: boolean;
  parts: number;
  runs: number;
  passedByUser: Record<string, number>;
  partsByUser: Record<string, number>;
} | null> {
  const { data, error } = await supabase.rpc("admin_practice_part_counts", {
    p_from: fromIso,
    p_to: toIso,
  });
  if (error) {
    if (routineMissing(error.message)) {
      noteMissingRoutine("admin_practice_part_counts", error.message);
    } else {
      console.error("Supabase admin_practice_part_counts", error.message);
    }
    return null;
  }
  const passedByUser: Record<string, number> = {};
  const partsByUser: Record<string, number> = {};
  let parts = 0;
  let runs = 0;
  for (const row of (Array.isArray(data) ? data : []) as {
    user_id?: unknown;
    parts?: unknown;
    passed?: unknown;
    runs?: unknown;
  }[]) {
    if (typeof row.user_id !== "string" || !learnerIds.has(row.user_id)) continue;
    const userParts = countFromRpc(row.parts);
    const userPassed = countFromRpc(row.passed);
    const userRuns = countFromRpc(row.runs);
    parts += userParts;
    runs += userRuns;
    if (userParts > 0) partsByUser[row.user_id] = userParts;
    if (userPassed > 0) passedByUser[row.user_id] = userPassed;
  }
  return { ready: true, parts, runs, passedByUser, partsByUser };
}

function countFromRpc(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function schemaObjectMissing(message: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    new RegExp(escaped, "i").test(message) &&
    /does not exist|schema cache|could not find/i.test(message)
  );
}

function skippedProbe(spec: StoreProbeSpec, detail: string): AdminStoreProbe {
  return {
    id: spec.id,
    label: spec.label,
    sqlFile: spec.sqlFile,
    severity: spec.severity,
    status: "skipped",
    detail,
  };
}

async function runStoreProbe(
  supabase: SupabaseClient,
  spec: StoreProbeSpec,
): Promise<AdminStoreProbe> {
  const base = {
    id: spec.id,
    label: spec.label,
    sqlFile: spec.sqlFile,
    severity: spec.severity,
  };

  if (spec.kind === "rpc") {
    const name = spec.rpc ?? TOTALS_RPC;
    const { error } = await supabase.rpc(name).limit(1);
    if (!error) {
      return { ...base, status: "ok", detail: "Function is reachable." };
    }
    if (schemaObjectMissing(error.message, name)) {
      return {
        ...base,
        status: "missing",
        detail: `Function is not in the schema. Run ${spec.sqlFile}.`,
      };
    }
    return { ...base, status: "error", detail: error.message };
  }

  const table = spec.table;
  const column = spec.column;
  if (!table || !column) {
    return { ...base, status: "error", detail: "Probe is missing a table or column." };
  }

  const { error } = await supabase
    .from(table)
    .select(column, { count: "exact", head: true });
  if (!error) {
    return {
      ...base,
      status: "ok",
      detail: spec.kind === "column" ? "Column is present." : "Table is reachable.",
    };
  }
  if (schemaObjectMissing(error.message, spec.kind === "column" ? column : table)) {
    return {
      ...base,
      status: "missing",
      detail:
        spec.kind === "column"
          ? `Column is missing. Re-run the ALTER statements in ${spec.sqlFile}.`
          : `Table is not in the schema. Run ${spec.sqlFile}.`,
    };
  }
  return { ...base, status: "error", detail: error.message };
}

/**
 * Head-only reads of the tables and RPCs admin pages depend on.
 * Does not list rows. Missing env skips every probe.
 */
export async function probeAdminStores(): Promise<AdminStoreProbe[]> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return STORE_PROBE_SPECS.map((spec) =>
      skippedProbe(spec, "Supabase URL or service role key is not set."),
    );
  }

  const byId = new Map<string, AdminStoreProbe>();
  for (const spec of STORE_PROBE_SPECS) {
    if (spec.dependsOn) {
      const parent = byId.get(spec.dependsOn);
      if (!parent || parent.status !== "ok") {
        const result = skippedProbe(
          spec,
          parent?.status === "missing"
            ? `${spec.dependsOn} is missing, so this was not checked.`
            : `${spec.dependsOn} is not reachable, so this was not checked.`,
        );
        byId.set(spec.id, result);
        continue;
      }
    }
    byId.set(spec.id, await runStoreProbe(supabase, spec));
  }
  return STORE_PROBE_SPECS.map((spec) => byId.get(spec.id)!);
}

function isMissingUiClicksTable(message: string): boolean {
  return (
    /ui_clicks|logged_at|counts/i.test(message) &&
    /does not exist|schema cache|could not find/i.test(message)
  );
}

/**
 * Store one flush: the taps buffered together, stamped when they were logged.
 * A missing or outdated table is reported and treated as saved so the app
 * keeps working. Re-run supabase/ui_clicks.sql to replace the daily totals.
 */
export async function recordUiClicks(
  userId: string,
  clicks: readonly UiClickCount[],
  now = Date.now(),
): Promise<"saved" | "missing" | "failed"> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId || clicks.length === 0) return "saved";

  const { error } = await supabase.from(CLICKS_TABLE).insert({
    user_id: userId,
    logged_at: new Date(now).toISOString(),
    counts: uiClickGroupCounts(clicks),
  });
  if (error) {
    if (isMissingUiClicksTable(error.message)) {
      console.error("Supabase ui_clicks schema is stale. Re-run supabase/ui_clicks.sql.", error.message);
      return "missing";
    }
    console.error("Supabase recordUiClicks insert", error.message);
    return "failed";
  }

  const { error: trimError } = await supabase
    .from(CLICKS_TABLE)
    .delete()
    .eq("user_id", userId)
    .lt("logged_at", uiClickCutoffIso(now));
  if (trimError && !isMissingUiClicksTable(trimError.message)) {
    console.error("Supabase recordUiClicks trim", trimError.message);
  }
  return "saved";
}

/** Flush groups for one student. `window` is the visit range; null is the retained history. */
export async function listStudentUiClicks(
  userId: string,
  window: { fromIso: string; toIso: string } | null,
): Promise<{ groups: UiClickGroup[]; missing: boolean } | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase || !userId) return null;

  const filtered = supabase
    .from(CLICKS_TABLE)
    .select("logged_at, counts")
    .eq("user_id", userId)
    .order("logged_at", { ascending: false })
    .limit(500);
  const query = window
    ? filtered.gte("logged_at", window.fromIso).lt("logged_at", window.toIso)
    : filtered;
  const { data, error } = await query;
  if (error) {
    if (isMissingUiClicksTable(error.message)) return { groups: [], missing: true };
    console.error("Supabase listStudentUiClicks", error.message);
    return null;
  }

  const groups = (data ?? []).flatMap((row) => {
    const record = row as { logged_at?: unknown; counts?: unknown };
    const group = uiClickGroupFromRow(record.logged_at, record.counts);
    return group ? [group] : [];
  });
  return { groups, missing: false };
}
