import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import chaptersFile from "@/data/chapters.json";
import grammarTopicsFile from "@/data/grammar/topics.json";
import grammarVerbsFile from "@/data/grammar/verbs.json";
import grammarTensesFile from "@/data/grammar/tenses.json";
import { getAvailableBerufe, publicMediaExists, type SessionClip } from "@/lib/content";
import { isAdminUser } from "@/lib/admins";
import { cefrLearnKey, type ContinueLevelCatalogEntry } from "@/lib/progress";
import {
  getUserLevelAccess,
  getViewerTrial,
  hasInterviewAccess,
  livingAccessFrom,
  withoutReservedAccess,
} from "@/lib/progress-store";
import { getAvailableWorkplaces } from "@/lib/living";
import {
  findClipGaps,
  topicsForLesson,
  type ClipGapRequest,
  type GrammarTopic,
  type VerbTable,
} from "@/lib/grammar-gaps";
import {
  grammarTopicContent,
  type GrammarTopicContent,
  type StoredGrammarTopic,
  type TenseTables,
} from "@/lib/grammar-lessons";
import {
  conjugationSegments,
  konjunktivIISegments,
  type ConjugationSegment,
  type StoredConjugationRow,
} from "@/lib/conjugation";
import { grammarNodeLayout, type GrammarNodeLayout } from "@/lib/grammar-node";
import { isSentenceOrderEligible } from "@/lib/sentence-order";
import { TRIAL_LEVEL_SLUG, trialOpens, type TrialView } from "@/lib/trial";
import { parseYouTubeUrl } from "@/lib/youtube";

export type LevelChapterMeta = {
  id: string;
  label: string;
  slug: string;
};

export type CefrLevel = {
  level: string;
  slug: string;
  chapters: LevelChapterMeta[];
};

type StoredClip = {
  filename: string;
  script: string;
  translationVi?: string;
  /** Set to true to keep this clip out of sentence-order cards. */
  noSentenceOrder?: boolean;
  /** Grammar gaps to add beyond the automatic ones. See grammar-gaps.ts. */
  gaps?: ClipGapRequest[];
  /** True keeps the clip off grammar gap cards; a list skips just those words. */
  noGaps?: boolean | string[];
  /** The verb's Präsens forms. The clip's script is the infinitive. See conjugation.ts. */
  conjugation?: StoredConjugationRow[];
  /** Perfekt forms with person labels, e.g. "ich" + "bin gegangen". */
  perfectConjugation?: StoredConjugationRow[];
  /** Konjunktiv II forms. The clip's script is the infinitive. One table per card. */
  konjunktivIIConjugation?: StoredConjugationRow[];
};

type StoredVideo = {
  title?: unknown;
  titleVi?: unknown;
  url?: unknown;
};

type StoredChapterFile = {
  clips: StoredClip[];
  videos?: StoredVideo[];
  /** Topics of the Lektion's grammar nodes. See docs/GRAMMAR_NODES.md. */
  grammar?: StoredGrammarTopic[];
};

/** A lesson video entered as a title plus a YouTube URL. `videoId` is null when the URL is not playable. */
export type ChapterVideo = {
  title: string;
  titleVi: string;
  url: string;
  videoId: string | null;
  startSeconds: number;
};

type CatalogLevel = {
  level: string;
  slug: string;
  chapters: LevelChapterMeta[];
};

const catalogLevels = chaptersFile as CatalogLevel[];
const grammarTopics = (grammarTopicsFile as { topics: GrammarTopic[] }).topics;
const grammarVerbs = grammarVerbsFile as VerbTable;
const grammarTenses = grammarTensesFile as TenseTables;
const levelsDir = join(process.cwd(), "src/data/levels");

function isStoredChapterFile(value: unknown): value is StoredChapterFile {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as StoredChapterFile).clips)
  );
}

function stripExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot <= 0 ? filename : filename.slice(0, dot);
}

/** German words in a clip script. Whitespace-separated tokens, not flashcards. */
export function countScriptWords(script: string): number {
  return script.trim().split(/\s+/).filter(Boolean).length;
}

/** Every Lektion in catalog order, as "levelSlug/chapterSlug". Grammar topics unlock in this order. */
function lessonOrder(): string[] {
  return catalogLevels.flatMap((level) =>
    (level.chapters ?? []).map((chapter) => `${level.slug}/${chapter.slug}`),
  );
}

/** Grammar topics taught by this Lektion or an earlier one. */
export function grammarTopicsForLesson(levelSlug: string, chapterSlug: string): GrammarTopic[] {
  return topicsForLesson(grammarTopics, `${levelSlug}/${chapterSlug}`, lessonOrder());
}

export function getGrammarVerbs(): VerbTable {
  return grammarVerbs;
}

/** Verb tables of the grammar nodes. Small enough to send to the browser, which deals the cards. */
export function getGrammarTenses(): TenseTables {
  return grammarTenses;
}

function toSessionClip(
  clip: StoredClip,
  levelSlug: string,
  chapterSlug: string,
  topics: readonly GrammarTopic[],
): SessionClip {
  const gaps = findClipGaps(clip, topics, grammarVerbs, `${levelSlug}/${chapterSlug}`);
  const conjugation = mapConjugationRows(clip.conjugation, levelSlug, chapterSlug, (row) =>
    conjugationSegments(clip.script, row.person, row.form),
  );
  const perfectConjugation = mapConjugationRows(clip.perfectConjugation, levelSlug, chapterSlug, (row) => [
    // Full Perfekt phrase is authored already (auxiliary + Partizip II).
    { text: row.form, tone: "stem" as const },
  ]);
  const konjunktivIIConjugation = mapConjugationRows(
    clip.konjunktivIIConjugation,
    levelSlug,
    chapterSlug,
    (row) => konjunktivIISegments(clip.script, row.person, row.form),
  );
  return {
    id: stripExtension(clip.filename),
    filename: clip.filename,
    script: clip.script,
    translationVi: clip.translationVi ?? "",
    audioPath: `${levelSlug}/${chapterSlug}/${clip.filename}`,
    sentenceOrder: isSentenceOrderEligible(clip),
    ...(gaps.length > 0 ? { gaps } : {}),
    ...(conjugation && conjugation.length > 0 ? { conjugation } : {}),
    ...(perfectConjugation && perfectConjugation.length > 0 ? { perfectConjugation } : {}),
    ...(konjunktivIIConjugation && konjunktivIIConjugation.length > 0
      ? { konjunktivIIConjugation }
      : {}),
  };
}

/** Row audio is omitted until the MP3 is on disk. Missing files stay listed in the content check. */
function mapConjugationRows(
  rows: StoredConjugationRow[] | undefined,
  levelSlug: string,
  chapterSlug: string,
  segmentsFor: (row: StoredConjugationRow) => ConjugationSegment[],
) {
  return rows?.map((row) => {
    const audioPath = `${levelSlug}/${chapterSlug}/${row.filename}`;
    return {
      person: row.person,
      form: row.form,
      segments: segmentsFor(row),
      audioPath: publicMediaExists(`audio/${audioPath}`) ? audioPath : null,
    };
  });
}

/**
 * Lesson JSON and audio files only change with a deploy, so production keeps
 * them in memory instead of re-reading disk on every request (the progress
 * heartbeat walks the whole catalog). Development re-reads so edits show up.
 */
const cacheContent = process.env.NODE_ENV === "production";
const chapterFileCache = new Map<string, StoredChapterFile | null>();

function loadChapterFile(
  levelSlug: string,
  chapterSlug: string,
): StoredChapterFile | null {
  const path = join(levelsDir, levelSlug, `${chapterSlug}.json`);
  if (cacheContent && chapterFileCache.has(path)) {
    return chapterFileCache.get(path) ?? null;
  }
  let file: StoredChapterFile | null = null;
  if (existsSync(path)) {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    file = isStoredChapterFile(parsed) ? parsed : null;
  }
  if (cacheContent) chapterFileCache.set(path, file);
  return file;
}

/** All CEFR levels from the catalog (including ones with no Lektionen yet). */
export function getCefrLevels(): CefrLevel[] {
  return catalogLevels.map((entry) => ({
    level: entry.level,
    slug: entry.slug,
    chapters: entry.chapters ?? [],
  }));
}

export function getCefrLevel(levelSlug: string): CefrLevel | undefined {
  return getCefrLevels().find((entry) => entry.slug === levelSlug);
}

/**
 * Lektionen listed in chapters.json that also have a content file on disk
 * (clips may still be empty — use getAvailableChapters for playable ones).
 */
export function getLevelChapters(levelSlug: string): LevelChapterMeta[] {
  const level = getCefrLevel(levelSlug);
  if (!level) {
    return [];
  }

  return level.chapters.filter((chapter) =>
    Boolean(loadChapterFile(levelSlug, chapter.slug)),
  );
}

/** Lektionen that have at least one clip and are ready to practice. */
export function getAvailableChapters(levelSlug: string): LevelChapterMeta[] {
  return getLevelChapters(levelSlug).filter(
    (chapter) => getChapterClips(levelSlug, chapter.slug).length > 0,
  );
}

/**
 * Levels that have at least one playable Lektion (non-empty clips).
 * Home can still show the full catalog; use this when unlocking cards.
 */
export function getAvailableLevels(): CefrLevel[] {
  return getCefrLevels().filter(
    (level) => getAvailableChapters(level.slug).length > 0,
  );
}

type LessonClipCatalogRow = { chapterSlug: string; clipIds: string[] };

/** Built once per server instance in production, like the lesson files it reads. */
let lessonClipCatalog: LessonClipCatalogRow[] | null = null;

/**
 * Playable clip ids per lesson, in catalog order. Shared slugs are omitted.
 * Every progress read and save calls this, so production builds it once.
 */
export function listLessonClipCatalog(): LessonClipCatalogRow[] {
  if (cacheContent && lessonClipCatalog) return lessonClipCatalog;
  const rows = buildLessonClipCatalog();
  if (cacheContent) lessonClipCatalog = rows;
  return rows;
}

function buildLessonClipCatalog(): LessonClipCatalogRow[] {
  const counts = new Map<string, number>();
  const rows: LessonClipCatalogRow[] = [];
  for (const level of getCefrLevels()) {
    for (const chapter of level.chapters) {
      counts.set(chapter.slug, (counts.get(chapter.slug) ?? 0) + 1);
      let clipIds: string[] = [];
      try {
        clipIds = getChapterClips(level.slug, chapter.slug).map((clip) => clip.id);
      } catch {
        clipIds = [];
      }
      rows.push({ chapterSlug: chapter.slug, clipIds });
    }
  }
  return rows.filter((row) => counts.get(row.chapterSlug) === 1);
}

export function getChapterClips(
  levelSlug: string,
  chapterSlug: string,
): SessionClip[] {
  const level = getCefrLevel(levelSlug);
  if (!level) {
    throw new Error(`Unknown CEFR level slug: "${levelSlug}"`);
  }

  const chapter = level.chapters.find((entry) => entry.slug === chapterSlug);
  if (!chapter) {
    throw new Error(
      `Unknown chapter "${chapterSlug}" for level "${levelSlug}"`,
    );
  }

  const file = loadChapterFile(levelSlug, chapterSlug);
  if (!file) {
    throw new Error(
      `Missing content file for ${levelSlug}/${chapterSlug}.json`,
    );
  }

  const topics = grammarTopicsForLesson(levelSlug, chapterSlug);
  return file.clips
    .filter((clip) =>
      publicMediaExists(`audio/${levelSlug}/${chapterSlug}/${clip.filename}`),
    )
    .map((clip) => toSessionClip(clip, levelSlug, chapterSlug, topics));
}

/**
 * Grammar topics of a Lektion's grammar nodes, with their tables built.
 * Examples and table rows whose MP3 is missing play nothing.
 */
export function getChapterGrammar(
  levelSlug: string,
  chapterSlug: string,
): GrammarTopicContent[] {
  const file = loadChapterFile(levelSlug, chapterSlug);
  if (!file?.grammar) return [];
  const hasAudio = (audioPath: string) => publicMediaExists(`audio/${audioPath}`);
  return file.grammar.map((topic) =>
    grammarTopicContent(topic, grammarTenses, `${levelSlug}/${chapterSlug}`, hasAudio),
  );
}

/** Part keys of each grammar topic's nodes, as progress and the trail use them. */
export function getChapterGrammarLayouts(levelSlug: string, chapterSlug: string): GrammarNodeLayout[] {
  return getChapterGrammar(levelSlug, chapterSlug).map((topic) =>
    grammarNodeLayout(`${levelSlug}/${chapterSlug}`, topic, grammarTenses),
  );
}

export type ChapterClipInventory = {
  listed: number;
  playable: number;
  missingAudio: number;
};

/** Clips listed in JSON vs files that actually exist on disk. */
export function getChapterClipInventory(
  levelSlug: string,
  chapterSlug: string,
): ChapterClipInventory | null {
  const file = loadChapterFile(levelSlug, chapterSlug);
  if (!file) return null;
  const listed = file.clips.filter(
    (clip) => typeof clip.filename === "string" && clip.filename.length > 0,
  ).length;
  let playable = 0;
  try {
    playable = getChapterClips(levelSlug, chapterSlug).length;
  } catch {
    playable = 0;
  }
  return {
    listed,
    playable,
    missingAudio: Math.max(0, listed - playable),
  };
}

function toChapterVideo(entry: StoredVideo): ChapterVideo | null {
  const title = typeof entry.title === "string" ? entry.title.trim() : "";
  const titleVi = typeof entry.titleVi === "string" ? entry.titleVi.trim() : "";
  const url = typeof entry.url === "string" ? entry.url.trim() : "";
  if (!title || !url) return null;

  const parsed = parseYouTubeUrl(url);
  return {
    title,
    titleVi,
    url,
    videoId: parsed?.videoId ?? null,
    startSeconds: parsed?.startSeconds ?? 0,
  };
}

/** Videos listed on a Lektion. Missing or empty means the lesson view hides the video card. */
export function getChapterVideos(
  levelSlug: string,
  chapterSlug: string,
): ChapterVideo[] {
  const file = loadChapterFile(levelSlug, chapterSlug);
  if (!file?.videos) return [];

  return file.videos.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const video = toChapterVideo(entry);
    return video ? [video] : [];
  });
}

export type LearnerCourse = {
  slug: string;
  label: string;
  href: string;
  unlocked: boolean;
};

/** Leben-in-Deutschland workplaces with playable scenes. `granted` null means every one (admins). */
function livingCourses(granted: readonly string[] | null): LearnerCourse[] {
  return getAvailableWorkplaces()
    .filter((workplace) => !granted || granted.includes(workplace.slug))
    .map((workplace) => ({
      slug: workplace.slug,
      label: workplace.label,
      href: `/living/${workplace.slug}`,
      unlocked: true,
    }));
}

/**
 * CEFR levels, then interview jobs and Leben-in-Deutschland workplaces when
 * those grants are on. Admins see every course. A running trial opens A1.1.
 */
export async function loadLearnerCourseMenu(user: {
  id?: string | null;
  email?: string | null;
}): Promise<{
  levels: LearnerCourse[];
  interviews: LearnerCourse[];
  living: LearnerCourse[];
  unlockedLevelSlugs: string[];
  trial: TrialView | null;
}> {
  const stored =
    isAdminUser(user) || !user.id ? null : await getUserLevelAccess(user.id);
  const trial = stored && user.id ? await getViewerTrial(user.id) : null;
  const unlockedLevelSlugs = stored
    ? [...withoutReservedAccess(stored), ...(trialOpens(trial, TRIAL_LEVEL_SLUG) ? [TRIAL_LEVEL_SLUG] : [])]
    : getCefrLevels().map((level) => level.slug);
  const interviewAccess = stored ? hasInterviewAccess(stored) : true;
  const unlocked = new Set(unlockedLevelSlugs);
  const levels = getCefrLevels().map((level) => ({
    slug: level.slug,
    label: level.level,
    href: `/learn/${level.slug}`,
    unlocked: unlocked.has(level.slug),
  }));
  const interviews = interviewAccess
    ? getAvailableBerufe().map((beruf) => ({
        slug: beruf.slug,
        label: beruf.label.split(" / ")[0]?.trim() || beruf.label,
        href: `/interview/${beruf.slug}`,
        unlocked: true,
      }))
    : [];
  const living = livingCourses(stored ? livingAccessFrom(stored) : null);
  return { levels, interviews, living, unlockedLevelSlugs, trial };
}

/** Every CEFR level and interview job, none of them openable. */
export function lockedLearnerCourses(): {
  levels: LearnerCourse[];
  interviews: LearnerCourse[];
  living: LearnerCourse[];
} {
  return {
    levels: getCefrLevels().map((level) => ({
      slug: level.slug,
      label: level.level,
      href: `/learn/${level.slug}`,
      unlocked: false,
    })),
    interviews: getAvailableBerufe().map((beruf) => ({
      slug: beruf.slug,
      label: beruf.label.split(" / ")[0]?.trim() || beruf.label,
      href: `/interview/${beruf.slug}`,
      unlocked: false,
    })),
    living: [],
  };
}

/** Lektionen for the level path, including ones that are not playable yet. */
export function buildLevelPathChapters(levelSlug: string) {
  const availableSlugs = new Set(
    getAvailableChapters(levelSlug).map((chapter) => chapter.slug),
  );
  return getLevelChapters(levelSlug).map((chapter) => {
    const clips = availableSlugs.has(chapter.slug)
      ? getChapterClips(levelSlug, chapter.slug)
      : [];
    // A Lektion with only grammar nodes is open on the trail too.
    const hasGrammar = getChapterGrammar(levelSlug, chapter.slug).length > 0;
    return {
      ...chapter,
      progressKey: cefrLearnKey(levelSlug, chapter.slug),
      hasAudio: availableSlugs.has(chapter.slug) || hasGrammar,
      clipCount: clips.length,
      practiceClips: clips.map((clip) => ({
        id: clip.id,
        script: clip.script,
        translationVi: clip.translationVi,
        sentenceOrder: clip.sentenceOrder,
        ...(clip.gaps ? { gaps: clip.gaps } : {}),
      })),
      wordCount: clips.reduce((total, clip) => total + countScriptWords(clip.script), 0),
    };
  });
}

/**
 * Progress keys of the Lektionen a learner can finish in this level, in path
 * order. Matches the open stops of `buildLevelPathChapters`.
 */
export function getLevelProgressKeys(levelSlug: string): string[] {
  const availableSlugs = new Set(
    getAvailableChapters(levelSlug).map((chapter) => chapter.slug),
  );
  return getLevelChapters(levelSlug)
    .filter(
      (chapter) =>
        availableSlugs.has(chapter.slug) ||
        getChapterGrammar(levelSlug, chapter.slug).length > 0,
    )
    .map((chapter) => cefrLearnKey(levelSlug, chapter.slug));
}

/** Catalog used to pick the CEFR level a learner should land on. */
export function getContinueLevelCatalog(): ContinueLevelCatalogEntry[] {
  return getCefrLevels().map((level) => ({
    level: level.level,
    slug: level.slug,
    chapters: getLevelChapters(level.slug).map((chapter) => {
      let clipCount = 0;
      try {
        clipCount = getChapterClips(level.slug, chapter.slug).length;
      } catch {
        clipCount = 0;
      }
      const videoIds = getChapterVideos(level.slug, chapter.slug).flatMap(
        (video) => (video.videoId ? [video.videoId] : []),
      );
      return {
        slug: chapter.slug,
        label: chapter.label,
        clipCount,
        videoIds,
        progressKey: cefrLearnKey(level.slug, chapter.slug),
        ...(getChapterGrammar(level.slug, chapter.slug).length > 0 ? { hasGrammar: true } : {}),
      };
    }),
  }));
}

/** Discover chapter JSON files under a level folder (dev helper / validation). */
export function listChapterFilesOnDisk(levelSlug: string): string[] {
  const dir = join(levelsDir, levelSlug);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length));
}
