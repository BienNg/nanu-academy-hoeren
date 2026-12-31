import { unstable_cache } from "next/cache";
import { buildCefrProgressCatalog } from "@/lib/admin-catalog";
import {
  buildContinuationReport,
  buildLearningCourseMap,
  dayNumberIso,
  readContinuationSource,
  vietnamDayNumber,
  type ContinuationReport,
  type StoppedStudent,
} from "@/lib/admin-learning";
import { listClassSchedules } from "@/lib/class-schedule-store";
import { listAdminDuels } from "@/lib/duel-store";
import { getCefrLevels } from "@/lib/levels";
import {
  listAdminListeningRuns,
  listAllUserProgress,
  readAdminContinuationSource,
  type AdminListSlice,
} from "@/lib/progress-store";

/** Shared by every admin page. Short enough that a dashboard stays current. */
export const ADMIN_LIST_CACHE_SECONDS = 45;

export const ADMIN_USER_PROGRESS_TAG = "admin-user-progress";
export const ADMIN_DUELS_TAG = "admin-duels";
export const ADMIN_LISTENING_RUNS_TAG = "admin-listening-runs";

/**
 * Server data cache only. Admin pages still call `requireAdmin()` and
 * `connection()`, so these rows are not a public page or CDN response.
 * The key is the list itself, never the date-range tab.
 */
const cachedUserProgress = unstable_cache(
  async (slice: AdminListSlice) => listAllUserProgress(slice),
  ["admin-user-progress", "pwa"],
  { revalidate: ADMIN_LIST_CACHE_SECONDS, tags: [ADMIN_USER_PROGRESS_TAG] },
);

const cachedAdminDuels = unstable_cache(async () => listAdminDuels(), ["admin-duels"], {
  revalidate: ADMIN_LIST_CACHE_SECONDS,
  tags: [ADMIN_DUELS_TAG],
});

const cachedAdminListeningRuns = unstable_cache(
  async () => listAdminListeningRuns(),
  ["admin-listening-runs"],
  { revalidate: ADMIN_LIST_CACHE_SECONDS, tags: [ADMIN_LISTENING_RUNS_TAG] },
);

export function listCachedUserProgress(slice: AdminListSlice = "account") {
  return cachedUserProgress(slice);
}

export function listCachedAdminDuels() {
  return cachedAdminDuels();
}

export function listCachedAdminListeningRuns() {
  return cachedAdminListeningRuns();
}

export const ADMIN_CONTINUATION_TAG = "admin-continuation";

export type AdminContinuation = { report: ContinuationReport; stopped: StoppedStudent[] };

class ContinuationReadError extends Error {
  constructor(readonly status: "setup" | "error") {
    super(`Continuation stats: ${status}`);
  }
}

/** Two reads: the student document and the class dates. A failure throws, so it is never cached. */
async function computeContinuation(): Promise<AdminContinuation> {
  const levels = getCefrLevels();
  const [read, schedules] = await Promise.all([
    readAdminContinuationSource(levels.map((level) => level.slug)),
    listClassSchedules(),
  ]);
  if (read.status !== "ready") throw new ContinuationReadError(read.status);
  const source = readContinuationSource(read.data);
  if (!source || !schedules) throw new ContinuationReadError("error");
  const { partsByCourse } = buildLearningCourseMap(buildCefrProgressCatalog());
  return buildContinuationReport({
    source,
    schedules,
    levels: levels.map((level) => ({
      slug: level.slug,
      label: level.level,
      lessons: level.chapters.map((chapter) => ({ key: `${level.slug}/${chapter.slug}`, label: chapter.label })),
      parts: partsByCourse.get(level.slug) ?? 0,
    })),
  });
}

/**
 * Keyed by the Vietnam day. An expired entry would still be served once while
 * it refreshes, and this tab can go unopened for a week. A new key cannot.
 */
const cachedContinuation = unstable_cache(
  // The day is only the cache key.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async (day: string) => computeContinuation(),
  ["admin-continuation", "v1"],
  { revalidate: 24 * 60 * 60, tags: [ADMIN_CONTINUATION_TAG] },
);

/** Database reads on the first call of a day, or after the tag is updated. */
export async function readCachedContinuation(): Promise<
  ({ status: "ready" } & AdminContinuation) | { status: "setup" | "error" }
> {
  try {
    const value = await cachedContinuation(dayNumberIso(vietnamDayNumber(Date.now())));
    return { status: "ready", ...value };
  } catch (error) {
    if (error instanceof ContinuationReadError) return { status: error.status };
    console.error("Continuation stats", error);
    return { status: "error" };
  }
}
