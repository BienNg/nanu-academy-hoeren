import { worldAreas } from "@/data/grammar/world";
import { isAdminUser } from "@/lib/admins";
import { publicMediaExists } from "@/lib/content";
import { resolveWorld, type WorldArea, type WorldGate } from "@/lib/grammar-world";
import type { TenseTables } from "@/lib/grammar-lessons";
import {
  getCefrLevel,
  getChapterClips,
  getGrammarTenses,
  getLevelChapters,
} from "@/lib/levels";
import { practiceNodeLayout } from "@/lib/practice-node";
import { cefrLearnKey } from "@/lib/progress";
import { getUserDashboardFlags, getUserLevelAccess, getViewerTrial } from "@/lib/progress-store";
import { trialOpens } from "@/lib/trial";

/**
 * Everything the mountain and the portal need. The map is large, so only a page
 * that draws the portal should receive it. `getWorldAreas` caches the map.
 */
export type GrammarWorldData = {
  areas: WorldArea[];
  tables: TenseTables;
  /** What opens each topic's stage, by topic id. */
  gates: Record<string, WorldGate>;
  /** Admins may open every node and every review, including a node whose audio is not recorded yet. */
  freePlay: boolean;
};

const storedAreas = worldAreas;

/**
 * The map is the same for every learner. Production resolves audio once per
 * server copy. Which stages are open is still decided per learner in
 * `loadGrammarWorld`.
 */
const cacheWorldAreas = process.env.NODE_ENV === "production";
let resolvedAreas: WorldArea[] | null = null;

/** The authored world with clip audio resolved. */
export function getWorldAreas(): WorldArea[] {
  if (cacheWorldAreas && resolvedAreas) return resolvedAreas;
  const areas = resolveWorld(storedAreas, (audioPath) => publicMediaExists(`audio/${audioPath}`));
  if (cacheWorldAreas) resolvedAreas = areas;
  return areas;
}

/**
 * The Lektion that opens a topic, and the parts of its first practice node.
 * Null when `opensWith` names no Lektion.
 */
function gateFor(
  opensWith: string,
  canOpen: (levelSlug: string, chapterSlug: string) => boolean,
  unlockAll: boolean,
): WorldGate | null {
  const [levelSlug, chapterSlug] = opensWith.split("/");
  if (!levelSlug || !chapterSlug) return null;
  const level = getCefrLevel(levelSlug);
  const chapter = getLevelChapters(levelSlug).find((entry) => entry.slug === chapterSlug);
  if (!level || !chapter) return null;
  const progressKey = cefrLearnKey(levelSlug, chapterSlug);
  let practiceParts: WorldGate["practiceParts"] = [];
  try {
    const clips = getChapterClips(levelSlug, chapterSlug);
    practiceParts = (practiceNodeLayout(`${levelSlug}/${chapterSlug}`, clips)[0] ?? []).map((part) => ({
      key: part.key,
      clipIds: [...part.clipIds],
    }));
  } catch {
    practiceParts = [];
  }
  const access = canOpen(levelSlug, chapterSlug);
  return {
    progressKey,
    practiceParts,
    access,
    unlocked: unlockAll && access,
    lessonHref: `/learn/${levelSlug}?lektion=${encodeURIComponent(chapterSlug)}`,
    lessonLabel: `${level.level} · ${chapter.label}`,
  };
}

/**
 * The world for one learner. Admins see every stage open and may play any
 * stop, even one whose audio is not recorded yet. A teacher sees the stages
 * of courses they were granted open, as on the Lektion path, and still climbs
 * them in order. A trial learner gets the topics its Lektionen open.
 */
export async function loadGrammarWorld(user: { id?: string | null; email?: string | null }): Promise<GrammarWorldData> {
  const admin = isAdminUser(user);
  const levelAccess = admin || !user.id ? null : new Set(await getUserLevelAccess(user.id));
  const trial = admin || !user.id ? null : await getViewerTrial(user.id);
  const canOpen = (levelSlug: string, chapterSlug: string) =>
    levelAccess === null || levelAccess.has(levelSlug) || trialOpens(trial, levelSlug, chapterSlug);
  const unlockAll = admin || (user.id ? (await getUserDashboardFlags(user.id)).teacher : false);
  const areas = getWorldAreas();
  const gates: Record<string, WorldGate> = {};
  for (const topic of areas.flatMap((area) => area.topics)) {
    const gate = gateFor(topic.opensWith, canOpen, unlockAll);
    if (gate) gates[topic.id] = gate;
  }
  return { areas, tables: getGrammarTenses(), gates, freePlay: admin };
}
