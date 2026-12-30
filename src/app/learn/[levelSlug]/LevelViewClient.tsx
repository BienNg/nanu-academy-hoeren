"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { BottomNav } from "@/components/BottomNav";
import dynamic from "next/dynamic";
import { BlitzrundeBanner } from "@/components/blitzrunde/BlitzrundeBanner";
import { GrammarPortal } from "@/components/grammar-world/GrammarPortal";
import { useGrammarWorld } from "@/components/grammar-world/useGrammarWorld";
import { firstOpenStage, type WorldTopic } from "@/lib/grammar-world";
import type { GrammarWorldData } from "@/lib/grammar-world-content";
import { CHUNKY_PRESS_SPRING } from "@/components/chunkyButton";
import { CourseMenu, type CourseMenuItem } from "@/components/CourseMenu";
import { OnboardingTour } from "@/components/onboarding/OnboardingTour";
import { TrialOverlay, TrialSignUpCard, TrialStatusCard, type TrialResults } from "@/components/TrialScreens";
import { readTrialScores } from "@/app/account/actions";
import type { PendingRating } from "@/lib/session-rating-store";
import { TodayXpChip } from "@/components/TodayXpChip";
import { ClassmateFinishLine } from "@/components/LeaderboardParts";
import {
  ChillPingu,
  FightingPingu,
  PATH_POSES,
  ReadingPingu,
  type PathPose,
} from "@/components/session/Pingu";
import { StudyClipList } from "@/components/session/StudyClipList";
import { AnimatePresence, motion, useScroll, useTransform, useReducedMotion } from "framer-motion";
import { Fragment, useCallback, useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  projectStudentDetail,
  type AdminCatalogCourse,
  type AdminLessonDetail,
} from "@/lib/admin-detail";
import {
  lessonNodeFromActivityId,
  lessonPathNodes,
  isLearnChapterCompleted,
  isStudyChapterCompleted,
  learnReviewedClipIds,
  nextListeningPart,
  nextNodePart,
  nextStudyPart,
  readClassmateFinish,
  type ClassmateFinish,
  type LessonFinishSide,
  type LessonPathNode,
  type NextPart,
  type StoredProgress,
} from "@/lib/progress";
import {
  LISTENING_FIRST_PART_XP,
  LISTENING_RERUN_PART_XP,
  STUDY_FIRST_PART_XP,
  STUDY_RERUN_PART_XP,
  xpForFinishedPasses,
} from "@/lib/xp";
import type { LiveRound } from "@/lib/blitzrunde-store";
import type { SessionClip } from "@/lib/content";
import type { GrammarGap } from "@/lib/grammar-gaps";
import {
  grammarNodeFromActivityId,
  grammarNodeKeys,
  type GrammarNodeKind,
  type GrammarNodeLayout,
} from "@/lib/grammar-node";
import { useProgress } from "@/lib/useProgress";
import { jumpTarget } from "@/lib/lesson-jump";
import {
  ONBOARDING_SKIP_REASON,
  onboardingSkipReasons,
  vocabHintLessonSlug,
  vocabListOpenedKey,
  type OnboardingTarget,
} from "@/lib/onboarding";
import { setOnboardingActive } from "@/lib/onboarding-gate";
import {
  TRIAL_CHAPTER_SLUGS,
  isTrialChapter,
  trialScreenFor,
  trialSeenKey,
  type TrialScreen,
  type TrialView,
} from "@/lib/trial";

/** Set once the tour is finished, so a client-side move to another map does not rerun it. */
// Loaded only for a learner with a class session to rate, and never on the server.
const SessionRatingPrompt = dynamic(() => import("@/components/session-rating/SessionRatingPrompt"), { ssr: false });

let onboardingFinishedThisSession = false;

type Chapter = {
  id: string;
  slug: string;
  label: string;
  /** Key into local progress. Defaults to the slug, as for CEFR Lektionen. */
  progressKey?: string;
  /** Base link for this lesson's study/practice pages. Defaults to /learn/<level>/<slug>. */
  href?: string;
  /** Header title. Defaults to "<level> - <label>". */
  title?: string;
  /** Caption under the title. Defaults to the lesson's video titles. */
  topic?: string | null;
  hasAudio?: boolean;
  clipCount?: number;
  wordCount?: number;
  practiceClips?: {
    id: string;
    script: string;
    translationVi?: string;
    sentenceOrder?: boolean;
    answer?: string;
    replies?: { text: string; correct: boolean; whyVi?: string }[];
    imageUrl?: string;
    gaps?: GrammarGap[];
  }[];
};

function progressKeyOf(chapter: Chapter): string {
  return chapter.progressKey ?? chapter.slug;
}

/** Words the learner has studied, or passed in listening practice. */
function dictionaryPlayableIds(
  progress: StoredProgress,
  chapterKey: string,
  clips: readonly { id: string }[],
  ready: boolean,
): Set<string> {
  if (!ready) return new Set();
  if (
    isStudyChapterCompleted(progress, chapterKey) ||
    isLearnChapterCompleted(progress, chapterKey)
  ) {
    return new Set(clips.map((clip) => clip.id));
  }
  const playable = new Set(learnReviewedClipIds(progress, chapterKey));
  for (const id of progress.learn[chapterKey]?.completedClipIds ?? []) playable.add(id);
  return playable;
}

/** Colors and wording that differ between a CEFR level and a Leben-in-Deutschland workplace. */
export type PathOptions = {
  theme?: "level" | "living";
  /** Banner kicker, icon and title. Defaults to the CEFR level banner. */
  kicker?: string;
  kickerIcon?: string;
  title?: string;
  description?: string;
  watermarkIcon?: string;
  /** Course menu entry this page belongs to. Defaults to /learn/<level>. */
  courseHref?: string;
  showBlitzrunde?: boolean;
  /** Trophy node after the last lesson, gold once every lesson is finished. */
  finish?: { title: string; subtitle: string; lockedText: string };
};

const PATH_THEMES = {
  level: {
    vars: {
      "--path-accent": "#0284c7",
      "--path-accent-deep": "#0369a1",
      "--path-accent-light": "#0ea5e9",
      "--path-guide": "#1cb0f6",
      "--path-node": "#3A81C6",
      "--path-node-lip": "#2C679F",
    },
    muted: "text-sky-100",
    soft: "text-sky-50",
  },
  living: {
    vars: {
      "--path-accent": "#e11d48",
      "--path-accent-deep": "#be123c",
      "--path-accent-light": "#f97316",
      "--path-guide": "#e11d48",
      "--path-node": "#e11d48",
      "--path-node-lip": "#be123c",
    },
    muted: "text-rose-100",
    soft: "text-rose-50",
  },
} as const;

type Level = {
  level: string;
  slug: string;
};

const springTransition = {
  type: "spring" as const,
  stiffness: 100,
  damping: 20,
  mass: 1,
};

/** Peak sideways swing of the path, in px. */
/**
 * Path taps share the chunky button spring: the stop sinks 4px while the
 * face's lip (`--lip`) collapses, then both spring back.
 */
const PATH_TAP = {
  rest: { y: 0, transition: CHUNKY_PRESS_SPRING },
  pressed: { y: 4, transition: CHUNKY_PRESS_SPRING },
};

function lipVariants(px: number) {
  return {
    rest: { "--lip": `${px}px`, transition: CHUNKY_PRESS_SPRING },
    pressed: { "--lip": "0px", transition: CHUNKY_PRESS_SPRING },
  };
}

const LIP_6 = lipVariants(6);
const LIP_7 = lipVariants(7);

/**
 * Breathing ring on the current stop: a soft, heavy spring swells it in and
 * lets it out, with a short rest between breaths like a sleeping animal.
 * Peak scale stays on this spring, so a bigger breath keeps the same tempo.
 *
 * Closest neighbors sit 12px apart (gap-3) and 21px sideways. Their ring
 * centers are about 110px apart, each ring 48px to the outer stroke. 1.14
 * leaves about 7px between those strokes at the peak.
 */
const RING_PULSE = {
  type: "spring" as const,
  stiffness: 8,
  damping: 5,
  mass: 1.5,
  repeat: Infinity,
  repeatType: "mirror" as const,
  repeatDelay: 0.4,
};
const RING_PULSE_SCALE = 1.14;

const MotionLink = motion.create(Link);

const PATH_AMPLITUDE_PX = 72;
/** Nodes per full left-right-left swing. */
const PATH_PERIOD = 8;
/** Mascot center, in px from the path's center line. */
const PATH_MASCOT_PX = 116;

/** Sideways offset of a path node: a smooth sine wave that swings left first. */
function pathShiftPx(index: number): number {
  return Math.round(-PATH_AMPLITUDE_PX * Math.sin((index * 2 * Math.PI) / PATH_PERIOD));
}

/**
 * The node where the snake bows farthest from the chord between its
 * neighbors. The mascot sits on the open side of that bend. `start` is the
 * first node's step on the level-wide path; the returned index is local.
 */
function pathWhiteSpace(
  nodeCount: number,
  start = 0,
): { index: number; side: "left" | "right" } | null {
  if (nodeCount < 1) return null;
  const at = (i: number) => pathShiftPx(start + i);
  if (nodeCount === 1) {
    return { index: 0, side: at(0) >= 0 ? "left" : "right" };
  }
  if (nodeCount === 2) {
    return { index: 1, side: at(1) >= 0 ? "left" : "right" };
  }
  let index = 1;
  let bow = 0;
  for (let i = 1; i < nodeCount - 1; i++) {
    const depth = at(i) - (at(i - 1) + at(i + 1)) / 2;
    if (Math.abs(depth) > Math.abs(bow)) {
      bow = depth;
      index = i;
    }
  }
  return { index, side: bow >= 0 ? "left" : "right" };
}

/**
 * One pose per Lektion. The deck is shuffled from the level slug so every
 * pose shows up, the order stays put across renders, and neighbors don't match.
 */
function pathPoses(seed: string, count: number): PathPose[] {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    state ^= seed.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  state >>>= 0;
  if (state === 0) state = 1;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const deal = (avoid?: PathPose) => {
    const deck = [...PATH_POSES];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const swap = deck[j];
      deck[j] = deck[i]!;
      deck[i] = swap!;
    }
    if (avoid && deck[0] === avoid) {
      const swapAt = deck.findIndex((pose, i) => i > 0 && pose !== avoid);
      if (swapAt > 0) {
        const swap = deck[swapAt];
        deck[swapAt] = deck[0]!;
        deck[0] = swap!;
      }
    }
    return deck;
  };
  const poses: PathPose[] = [];
  while (poses.length < count) {
    for (const pose of deal(poses.at(-1))) {
      poses.push(pose);
      if (poses.length === count) break;
    }
  }
  return poses;
}

type TrailNode = {
  key: string;
  icon: string;
  href: string | null;
  percent: number;
  /** Parts on this node. More than one splits the progress ring. */
  partCount: number;
  partsDone: number;
  complete: boolean;
  struggling: boolean;
  primary: string | null;
  secondary: string | null;
  /** Start card shown before the page opens. Null keeps a direct link. */
  start: StartOffer | null;
  /** Which first-pass stamp this node's start card looks up. Grammar and video stay null. */
  finishSide: LessonFinishSide | null;
  label: string;
};

type StartOffer = {
  title: string;
  exercise: string;
  detail: string;
  /** Null for nodes that give no XP yet; the button then just says start. */
  xp: number | null;
  href: string;
};

function clipUnit(clips: readonly { script?: string }[]): "từ" | "câu" {
  const sentence = clips.some(
    (clip) => (clip.script ?? "").trim().split(/\s+/).filter(Boolean).length > 1,
  );
  return sentence ? "câu" : "từ";
}

function startOffer(
  title: string,
  part: NextPart,
  xp: number,
  href: string,
): StartOffer {
  const unit = clipUnit(part.clips);
  return {
    title,
    exercise: `Bài tập ${part.partNumber} / ${part.partCount}`,
    detail: part.rerun ? `Ôn ${part.clips.length} ${unit}` : `Học ${part.clips.length} ${unit} mới`,
    xp,
    href,
  };
}

function lessonTopic(lesson: AdminLessonDetail | undefined): string | null {
  const titles =
    lesson?.videos
      .map((video) => {
        const title = video.title.trim();
        const titleVi = video.titleVi.trim();
        if (!title) return "";
        return titleVi ? `${title} · ${titleVi}` : title;
      })
      .filter(Boolean) ?? [];
  return titles.length > 0 ? titles.join(" & ") : null;
}

/** Kicker and title for the sticky lesson bar and the in-path section label. */
function lessonBannerCopy(
  levelLabel: string,
  chapter: Chapter,
  lesson: AdminLessonDetail | undefined,
): { kicker: string; title: string } {
  const name = chapter.title ?? `${levelLabel} - ${chapter.label}`;
  const topic = chapter.topic ?? lessonTopic(lesson);
  if (chapter.hasAudio === false) return { kicker: "Coming soon", title: name };
  if (topic) {
    return { kicker: `${levelLabel} · ${chapter.label}`.toUpperCase(), title: topic };
  }
  return { kicker: levelLabel.toUpperCase(), title: name };
}

function lessonHasVocab(lesson: AdminLessonDetail | undefined, open: boolean): boolean {
  return (
    open &&
    (lesson?.activities.some((activity) => lessonNodeFromActivityId(activity.id)?.kind === "study") ??
      false)
  );
}

/**
 * Start card for one Study or Practice node of a CEFR Lektion.
 * An unfinished node offers its next part. A finished node always starts
 * again at part 1; the session then plays every part, and the next review does too.
 */
function nodeStartOffer(
  node: LessonPathNode<{ id: string; script?: string }>,
  doneIds: readonly string[],
  lessonHref: string,
): StartOffer {
  const study = node.kind === "study";
  const next = nextNodePart(node, doneIds);
  const replay = next == null;
  const localPart = replay ? 1 : next.partNumber - node.firstPart + 1;
  // Cards of one clip can span two practice parts, so a replay counts each clip once.
  const clips = replay ? [...new Map(node.parts.flat().map((clip) => [clip.id, clip])).values()] : next.clips;
  const unit = clipUnit(clips);
  return {
    title: study ? "Học từ vựng" : "Luyện tập",
    exercise: `Phần ${localPart} / ${node.parts.length}`,
    detail: replay ? `Ôn ${clips.length} ${unit}` : `Học ${clips.length} ${unit} mới`,
    xp: study
      ? replay
        ? STUDY_RERUN_PART_XP
        : STUDY_FIRST_PART_XP
      : replay
        ? LISTENING_RERUN_PART_XP
        : LISTENING_FIRST_PART_XP,
    href: `${lessonHref}/${study ? "study" : "practice"}?node=${node.node}`,
  };
}

/**
 * Start card for a grammar node: the first unfinished part, or part 1 once
 * every part is done. The session plays the rest, then the next review starts over.
 */
function grammarStartOffer(
  layout: GrammarNodeLayout,
  kind: GrammarNodeKind,
  doneKeys: readonly string[],
  lessonHref: string,
): StartOffer {
  const keys = grammarNodeKeys(layout, kind);
  const done = new Set(doneKeys);
  const open = keys.findIndex((key) => !done.has(key));
  const part = open < 0 ? 1 : open + 1;
  return {
    title: kind === "study" ? "Học ngữ pháp" : "Luyện ngữ pháp",
    exercise: `Phần ${part} / ${keys.length}`,
    detail: open < 0 ? `Ôn: ${layout.titleVi}` : layout.titleVi,
    xp: null,
    href: `${lessonHref}/grammar/${kind}?topic=${encodeURIComponent(layout.topicId)}&part=${part}`,
  };
}

function lessonTrailNodes(
  lesson: AdminLessonDetail | undefined,
  lessonHref: string,
  videoHref: (videoId: string) => string,
  startFor: (activityId: string) => StartOffer | null,
): TrailNode[] {
  if (!lesson) return [];

  const videos = lesson.videos.map((video) => ({
    key: video.id,
    icon: "smart_display",
    href: videoHref(video.id),
    percent: video.status === "watched" ? 100 : 0,
    partCount: 0,
    partsDone: 0,
    complete: video.status === "watched",
    struggling: false,
    primary: video.title,
    secondary: video.titleVi || null,
    start: null,
    finishSide: null,
    label: [
      video.title,
      video.titleVi || null,
      video.status === "watched" ? "đã xem" : null,
    ]
      .filter(Boolean)
      .join(", "),
  }));

  const activities = lesson.activities.map((activity) => {
    const partProgress =
      activity.partCount > 1 ? `${activity.partsDone}/${activity.partCount}` : null;
    const grammarNode = grammarNodeFromActivityId(activity.id);
    if (grammarNode) {
      const study = grammarNode.kind === "study";
      return {
        key: activity.id,
        icon: study ? "grammar_study" : "grammar_practice",
        href: `${lessonHref}/grammar/${grammarNode.kind}?topic=${encodeURIComponent(grammarNode.topicId)}`,
        percent: activity.percent,
        partCount: activity.partCount,
        partsDone: activity.partsDone,
        complete: activity.status === "completed",
        struggling: false,
        primary: null,
        secondary: null,
        start: startFor(activity.id),
        finishSide: null,
        label: [study ? "Ngữ pháp" : "Luyện ngữ pháp", partProgress].filter(Boolean).join(", "),
      };
    }
    const trailNode = lessonNodeFromActivityId(activity.id);
    const isStudy = trailNode?.kind === "study";
    const numbered = /-\d+$/.test(activity.id) && trailNode ? ` ${trailNode.node}` : "";
    const label = isStudy
      ? [`Study${numbered}`, partProgress].filter(Boolean).join(", ")
      : [`Luyện tập${numbered}`, partProgress].filter(Boolean).join(", ");
    const page = isStudy ? "study" : "practice";
    const finishSide: LessonFinishSide = page;
    return {
      key: activity.id,
      icon: isStudy ? "menu_book" : "fitness_center",
      href: numbered ? `${lessonHref}/${page}?node=${trailNode?.node}` : `${lessonHref}/${page}`,
      percent: activity.percent,
      partCount: activity.partCount,
      partsDone: activity.partsDone,
      complete: activity.status === "completed",
      struggling: activity.struggling,
      primary: null,
      secondary: null,
      start: startFor(activity.id),
      finishSide,
      label,
    };
  });

  return [...videos, ...activities];
}

function isVideoTrailNode(node: TrailNode): boolean {
  return node.icon === "smart_display";
}

/** "Bắt đầu" before any progress, "Học tiếp" once the node is underway. */
function continueGuideLabel(node: TrailNode): "Bắt đầu" | "Học tiếp" {
  return node.percent > 0 ? "Học tiếp" : "Bắt đầu";
}

/** White guidebook, drawn to sit on the colored lesson bar. */
function GuidebookIcon() {
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden="true">
      <rect
        x="7"
        y="4.5"
        width="18"
        height="23"
        rx="3"
        fill="none"
        stroke="white"
        strokeWidth="2.2"
      />
      <path
        d="M11.5 11.5 H20.5 M11.5 16 H20.5 M11.5 20.5 H17"
        stroke="white"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Sticky lesson bar: section kicker and title on the left, vocabulary on the right.
 * Matches the unit header that stays under the stats row while its path is on screen.
 */
function LessonStickyBanner({
  kicker,
  title,
  showVocab,
  showHint,
  tourWords,
  reduceMotion,
  onVocab,
}: {
  kicker: string;
  title: string;
  showVocab: boolean;
  showHint: boolean;
  tourWords: boolean;
  reduceMotion: boolean;
  onVocab: () => void;
}) {
  return (
    <div className="flex min-h-[4.75rem] rounded-2xl bg-[var(--path-accent-light)] text-white shadow-[0_4px_0_0_var(--path-accent)]">
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-4 py-3">
        <p className="text-[11px] font-extrabold tracking-wider text-white/80 uppercase">{kicker}</p>
        <p className="line-clamp-2 text-left text-[17px] font-extrabold leading-5 tracking-tight">
          {title}
        </p>
      </div>
      {showVocab ? (
        <button
          type="button"
          aria-label="Từ vựng"
          data-tour={tourWords ? "words" : undefined}
          onClick={onVocab}
          className="relative flex w-[4.75rem] shrink-0 items-center justify-center rounded-r-2xl border-l-2 border-white/35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:bg-black/10"
        >
          {showHint ? <VocabListHint reduceMotion={reduceMotion} /> : null}
          <GuidebookIcon />
        </button>
      ) : null}
    </div>
  );
}

/** Section label between Lektionen: a title held between two rules. */
function LessonSectionTitle({ title }: { title: string }) {
  return (
    <div className="flex w-full items-center gap-4 px-1 py-6">
      <span className="h-px flex-1 bg-[#d4d4d8]" aria-hidden="true" />
      <h2 className="max-w-[70%] text-center text-[15px] font-bold leading-5 text-[#afafaf]">
        {title}
      </h2>
      <span className="h-px flex-1 bg-[#d4d4d8]" aria-hidden="true" />
    </div>
  );
}

/** A quiet nudge beside the vocabulary button, until the learner opens the list. */
function VocabListHint({ reduceMotion }: { reduceMotion: boolean }) {
  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 right-[calc(100%+8px)] flex items-center"
      animate={reduceMotion ? { y: "-50%" } : { y: ["-50%", "calc(-50% - 3px)", "-50%"] }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : { duration: 2.2, repeat: Infinity, ease: "easeInOut" }
      }
    >
      <span
        className="flex items-center"
        style={{ filter: "drop-shadow(0 2px 0 #dae2fd)" }}
      >
        <span className="rounded-2xl bg-white px-2.5 py-1 text-[13px] font-bold whitespace-nowrap text-[var(--path-accent)]">
          Xem từ ở đây
        </span>
        <svg viewBox="0 0 8 14" className="-ml-px h-3.5 w-2" aria-hidden="true">
          <path d="M0 0 L8 7 L0 14 Z" fill="#ffffff" />
        </svg>
      </span>
    </motion.span>
  );
}

/** Lektionen where Pingu cheers the student on until they finish it, keyed by level/chapter slug. */
const PEP_TALKS: Record<string, string> = {
  "a1-1/lektion-3":
    "Lektion này rất quan trọng và hơi khó vì phần chia động từ. Đừng bỏ cuộc nhé, bạn làm được mà!",
};

const PEP_TALK_EMPHASIS = "rất quan trọng";

function pepTalkCopy(text: string) {
  const at = text.indexOf(PEP_TALK_EMPHASIS);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <strong className="font-extrabold text-[#1c1c1e]">{PEP_TALK_EMPHASIS}</strong>
      {text.slice(at + PEP_TALK_EMPHASIS.length)}
    </>
  );
}

/** Clearance kept around trail stops (their progress ring overhangs the li) and between Pingu and his bubble. */
const PEP_TALK_RING_PX = 40;
const PEP_TALK_GAP_PX = 8;
const PEP_TALK_PINGU_PX = 78;
const PEP_TALK_MIN_WIDTH_PX = 112;
const PEP_TALK_MAX_WIDTH_PX = 156;

/** Where the pep talk goes. A null width means no gap fits the bubble, so Pingu stands alone. */
type PepTalkSpot = { top: number; width: number | null };

/**
 * Finds the open column on `side` of the trail tall enough for the bubble with
 * Pingu under it, as close to the anchor stop as it can, without touching any stop.
 */
function pepTalkSpot(
  list: HTMLElement,
  self: HTMLElement,
  bubble: HTMLElement,
  side: "left" | "right",
): PepTalkSpot {
  const box = list.getBoundingClientRect();
  const stops = [...list.children]
    .filter((child): child is HTMLElement => child !== self && child instanceof HTMLElement)
    .map((child) => {
      const rect = child.getBoundingClientRect();
      return {
        top: rect.top - box.top - PEP_TALK_GAP_PX,
        bottom: rect.bottom - box.top + PEP_TALK_GAP_PX,
        left: rect.left - box.left - PEP_TALK_RING_PX,
        right: rect.right - box.left + PEP_TALK_RING_PX,
        anchor: child.hasAttribute("data-pep-anchor"),
      };
    });
  const anchor = stops.find((stop) => stop.anchor);
  const target = anchor ? (anchor.top + anchor.bottom) / 2 : box.height / 2;
  const heightAt = new Map<number, number>();
  const bubbleHeight = (width: number) => {
    let height = heightAt.get(width);
    if (height == null) {
      bubble.style.width = `${width}px`;
      height = bubble.offsetHeight;
      heightAt.set(width, height);
    }
    return height;
  };
  const freeWidth = (top: number, bottom: number) => {
    let width = box.width;
    for (const stop of stops) {
      if (stop.bottom <= top || stop.top >= bottom) continue;
      width = Math.min(width, side === "left" ? stop.left : box.width - stop.right);
    }
    return Math.min(Math.floor(width), PEP_TALK_MAX_WIDTH_PX);
  };
  let best: (PepTalkSpot & { miss: number }) | null = null;
  for (let top = 0; top < box.height; top += 4) {
    // Width depends on the stops beside the spot, and height on the width, so settle both together.
    let width = PEP_TALK_MAX_WIDTH_PX;
    let height = 0;
    for (let pass = 0; pass < 4; pass++) {
      height = bubbleHeight(width) + PEP_TALK_GAP_PX + PEP_TALK_PINGU_PX;
      const fits = freeWidth(top, top + height);
      if (fits === width) break;
      width = fits;
      if (width < PEP_TALK_MIN_WIDTH_PX) break;
    }
    if (width < PEP_TALK_MIN_WIDTH_PX || top + height > box.height) continue;
    if (freeWidth(top, top + bubbleHeight(width) + PEP_TALK_GAP_PX + PEP_TALK_PINGU_PX) < width) {
      continue;
    }
    const miss = Math.abs(top + height - PEP_TALK_PINGU_PX / 2 - target);
    if (!best || miss < best.miss) best = { top, width, miss };
  }
  if (best) return { top: best.top, width: best.width };
  return { top: anchor ? anchor.top + PEP_TALK_GAP_PX : 0, width: null };
}

/**
 * The motivating Pingu with his bubble over him, placed in the open space
 * beside the trail on the mascot's side. The stops keep their places; if no
 * gap is big enough, he stands alone in the mascot's spot instead.
 */
function PepTalk({
  text,
  side,
  reduceMotion,
}: {
  text: string;
  side: "left" | "right";
  reduceMotion: boolean;
}) {
  const selfRef = useRef<HTMLLIElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<PepTalkSpot | null>(null);
  const fromLeft = side === "left";

  useLayoutEffect(() => {
    const self = selfRef.current;
    const list = self?.parentElement;
    const bubble = bubbleRef.current;
    if (!self || !list || !bubble) return;
    const place = () => {
      const next = pepTalkSpot(list, self, bubble, side);
      bubble.style.width = next.width == null ? "" : `${next.width}px`;
      setSpot(next);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    return () => observer.disconnect();
  }, [side, text]);

  return (
    <li
      ref={selfRef}
      className={`pointer-events-none absolute z-10 flex flex-col items-center ${
        fromLeft ? "left-0" : "right-0"
      } ${spot ? "" : "invisible"}`}
      style={{ top: spot?.top ?? 0 }}
    >
      <motion.div
        ref={bubbleRef}
        role="note"
        className={`relative rounded-2xl border-2 border-[#e5e5e5] bg-white px-3.5 py-3 ${
          spot && spot.width == null ? "invisible absolute" : ""
        }`}
        style={{ transformOrigin: "50% 100%" }}
        initial={reduceMotion ? false : { opacity: 0, scale: 0.6 }}
        whileInView={{ opacity: 1, scale: 1 }}
        viewport={{ once: true, amount: 0.6 }}
        transition={reduceMotion ? { duration: 0 } : { ...PEP_TALK_POP, delay: 0.2 }}
      >
        <svg
          viewBox="0 0 22 11"
          className="absolute top-full left-1/2 h-[11px] w-[22px] -translate-x-1/2 -translate-y-[2px]"
          aria-hidden="true"
        >
          <path
            d="M1 1.2 L11 10.2 L21 1.2"
            fill="white"
            stroke="#e5e5e5"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M2.5 1.2 H19.5" stroke="white" strokeWidth="3" />
        </svg>
        <p className="relative text-left text-[13px] leading-[18px] font-medium text-balance text-[#4a4a4c]">
          {pepTalkCopy(text)}
        </p>
      </motion.div>
      <div className="mt-2" aria-hidden="true">
        <FightingPingu size={PEP_TALK_PINGU_PX} />
      </div>
    </li>
  );
}

const PEP_TALK_POP = { type: "spring" as const, stiffness: 460, damping: 18, mass: 0.72 };

function ContinueGuideBubble({
  label,
  reduceMotion,
}: {
  label: string;
  reduceMotion: boolean;
}) {
  return (
    <div className="pointer-events-none absolute top-1 left-1/2 z-20 -translate-x-1/2">
      <motion.div
        aria-hidden="true"
        className="flex flex-col items-center"
        style={{
          filter:
            "drop-shadow(0 1px 0 rgba(0,0,0,0.05)) drop-shadow(0 8px 14px rgba(28,27,31,0.14))",
        }}
        animate={reduceMotion ? { y: 0 } : { y: [0, -6, 0] }}
        transition={
          reduceMotion
            ? { duration: 0 }
            : { duration: 1.6, repeat: Infinity, ease: "easeInOut" }
        }
      >
        <span className="rounded-2xl bg-white px-3 py-1.5 text-[13px] font-extrabold tracking-[0.06em] whitespace-nowrap text-[var(--path-guide)] uppercase">
          {label}
        </span>
        <svg viewBox="0 0 20 9" className="-mt-px h-[9px] w-5" aria-hidden="true">
          <path d="M0 0 H20 L10 9 Z" fill="#ffffff" />
        </svg>
      </motion.div>
    </div>
  );
}

/**
 * First stop on the next locked Lektion: a fast-forward node that opens the
 * jump test for the Lektion before it.
 */
function JumpNode({
  href,
  label,
  reduceMotion,
}: {
  href: string;
  label: string;
  reduceMotion: boolean;
}) {
  return (
    <MotionLink
      href={href}
      aria-label={label}
      className="flex flex-col items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--path-accent)]"
      variants={PATH_TAP}
      initial={false}
      animate="rest"
      whileTap={reduceMotion ? undefined : "pressed"}
    >
      <motion.span
        variants={LIP_7}
        className="relative flex h-[70px] w-[70px] items-center justify-center rounded-full border-t-2 border-white/40 bg-[var(--path-node)] text-white shadow-[0_var(--lip,7px)_0_0_var(--path-node-lip)]"
      >
        <svg viewBox="0 0 64 64" className="h-10 w-10" aria-hidden="true">
          <path
            d="M12 18 L31 32 L12 46 Z M33 18 L52 32 L33 46 Z"
            fill="#FFFFFF"
            stroke="#FFFFFF"
            strokeWidth="5"
            strokeLinejoin="round"
          />
        </svg>
      </motion.span>
    </MotionLink>
  );
}

/**
 * On an open Lektion, video nodes stay open so a leading run can be skipped.
 * The first node after those videos is open too, and so is every finished
 * node. Every other node stays locked until each Study and Practice node
 * before it is complete. Admins and teachers skip that sequence
 * on a real Lektion they can open. Coming soon lessons stay locked for everyone.
 */
function trailNodeLocked(
  nodes: readonly TrailNode[],
  index: number,
  lessonOpen: boolean,
  unlockAll = false,
): boolean {
  if (unlockAll && lessonOpen) return false;
  if (!lessonOpen) return true;
  const node = nodes[index];
  if (!node || isVideoTrailNode(node)) return false;
  // The grammar world node only exists once its stage is open.
  if (node.icon === "grammar_world") return false;
  // A finished node stays open for replay, even after an earlier gap.
  if (node.complete) return false;

  let lead = 0;
  while (lead < nodes.length && isVideoTrailNode(nodes[lead])) lead += 1;
  if (index <= lead) return false;

  return nodes
    .slice(lead, index)
    .some((earlier) => !isVideoTrailNode(earlier) && !earlier.complete);
}

/**
 * The ring circles the face and its 6px lip together: its center drops by
 * half the lip, so a 3px gap clears both the top edge and the lip below.
 */
const RING_STROKE = 7;
const RING_DROP = 3;
const RING_RADIUS = 35 + RING_DROP + 3 + RING_STROKE / 2;
const RING_BOX = 2 * (RING_RADIUS + RING_STROKE / 2);
const RING_PLACE = {
  width: RING_BOX,
  height: RING_BOX,
  left: 35 - RING_BOX / 2,
  top: 35 + RING_DROP - RING_BOX / 2,
};
/** Layout room for the ring so it never covers the label or the next stop. */
const RING_ROOM = {
  marginTop: -RING_PLACE.top,
  marginBottom: RING_PLACE.top + RING_BOX - 70,
};

function ProgressRing({
  percent,
  parts,
  partsDone,
  track,
  stroke,
}: {
  percent: number;
  /** More than one part draws that many arcs. A finished part fills its arc. */
  parts: number;
  partsDone: number;
  track: string;
  stroke: string;
}) {
  const radius = RING_RADIUS;
  const circumference = 2 * Math.PI * radius;
  const count = Math.max(0, Math.round(parts));
  const done = Math.min(count, Math.max(0, Math.round(partsDone)));

  if (count > 1) {
    const slot = circumference / count;
    const gap = Math.min(10, slot * 0.18) + (RING_STROKE - 5);
    const segment = slot - gap;
    return (
      <svg
        className="h-full w-full -rotate-90 overflow-visible"
        viewBox={`0 0 ${RING_BOX} ${RING_BOX}`}
        aria-hidden="true"
      >
        {Array.from({ length: count }, (_, index) => (
          <circle
            key={index}
            cx={RING_BOX / 2}
            cy={RING_BOX / 2}
            r={radius}
            fill="none"
            style={{ stroke: index < done ? stroke : track }}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={`${segment} ${circumference - segment}`}
            strokeDashoffset={-index * (segment + gap)}
          />
        ))}
      </svg>
    );
  }

  const clamped = Math.min(100, Math.max(0, percent));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <svg
      className="h-full w-full -rotate-90 overflow-visible"
      viewBox={`0 0 ${RING_BOX} ${RING_BOX}`}
      aria-hidden="true"
    >
      <circle cx={RING_BOX / 2} cy={RING_BOX / 2} r={radius} fill="none" style={{ stroke: track }} strokeWidth={RING_STROKE} />
      {clamped > 0 ? (
        <circle
          cx={RING_BOX / 2}
          cy={RING_BOX / 2}
          r={radius}
          fill="none"
          style={{ stroke }}
          strokeWidth={RING_STROKE}
          strokeLinecap={clamped >= 100 ? "butt" : "round"}
          strokeDasharray={circumference}
          strokeDashoffset={clamped >= 100 ? 0 : dashOffset}
        />
      ) : null}
    </svg>
  );
}

/**
 * Lesson-path glyphs from the design reference, drawn on a 64px grid.
 * Video, words, and practice sit on the round nodes. The word list sits on the side button.
 * `onWhite` uses the light-background drawings, where white fills become blue or navy.
 */
export function LessonPathIcon({
  name,
  className,
  onWhite = false,
}: {
  name: string;
  className?: string;
  onWhite?: boolean;
}) {
  const svg = {
    viewBox: "0 0 64 64",
    fill: "none" as const,
    "aria-hidden": true as const,
    className,
  };

  if (name === "smart_display") {
    return onWhite ? (
      <svg {...svg}>
        <rect x="7" y="17" width="50" height="36" rx="10" fill="#0A4FA0" />
        <rect x="7" y="12" width="50" height="36" rx="10" fill="#0071E3" />
        <path
          d="M27 22 L41 30 L27 38 Z"
          fill="#FFFFFF"
          stroke="#FFFFFF"
          strokeWidth="5"
          strokeLinejoin="round"
        />
      </svg>
    ) : (
      <svg {...svg}>
        <rect x="7" y="17" width="50" height="36" rx="10" fill="#B9D2EE" />
        <rect x="7" y="12" width="50" height="36" rx="10" fill="#FFFFFF" />
        <path
          d="M27 22 L41 30 L27 38 Z"
          fill="#FF9500"
          stroke="#FF9500"
          strokeWidth="5"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (name === "menu_book") {
    return onWhite ? (
      <svg {...svg}>
        <path d="M5 21 Q5 17 9 17 H55 Q59 17 59 21 V50 Q59 54 55 54 H9 Q5 54 5 50 Z" fill="#232F4B" />
        <path d="M9 14 Q22 9 32 16 V49 Q22 43 9 46 Z" fill="#E3EEFB" />
        <path d="M55 14 Q42 9 32 16 V49 Q42 43 55 46 Z" fill="#C9DFF8" />
        <path
          d="M14 23 Q21 21 27 24 M14 30 Q21 28 27 31 M14 37 Q19 36 23 37"
          stroke="#0071E3"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M37 31 Q43 28 50 30 M37 38 Q43 35 50 37"
          stroke="#0071E3"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path d="M40 10 H48 V27 L44 23.5 L40 27 Z" fill="#FF9500" />
      </svg>
    ) : (
      <svg {...svg}>
        <path d="M5 21 Q5 17 9 17 H55 Q59 17 59 21 V50 Q59 54 55 54 H9 Q5 54 5 50 Z" fill="#232F4B" />
        <path d="M9 14 Q22 9 32 16 V49 Q22 43 9 46 Z" fill="#FFFFFF" />
        <path d="M55 14 Q42 9 32 16 V49 Q42 43 55 46 Z" fill="#E3EEFB" />
        <path
          d="M14 23 Q21 21 27 24 M14 30 Q21 28 27 31 M14 37 Q19 36 23 37"
          stroke="#6DB2F7"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M37 31 Q43 28 50 30 M37 38 Q43 35 50 37"
          stroke="#6DB2F7"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path d="M40 10 H48 V27 L44 23.5 L40 27 Z" fill="#FFC83D" />
      </svg>
    );
  }

  if (name === "grammar_world") {
    return (
      <svg {...svg}>
        <path d="M4 52 L24 16 L33 32 L40 23 L60 52 Z" fill={onWhite ? "#7c3aed" : "#FFFFFF"} />
        <path d="M24 16 L30 26 L26 24 L22 27.5 L19.5 23.5 Z" fill={onWhite ? "#ddd0fb" : "#c4b5fd"} />
        <path
          d="M49 4 L51.2 9.8 L57.4 10.4 L52.8 14.4 L54.2 20.4 L49 17.2 L43.8 20.4 L45.2 14.4 L40.6 10.4 L46.8 9.8 Z"
          fill={onWhite ? "#FF9500" : "#FFC83D"}
        />
      </svg>
    );
  }

  if (name === "grammar_study" || name === "grammar_practice") {
    // A small conjugation table with the class slide's column colors:
    // Präsens cyan, Perfekt orange, Präteritum purple. Practice adds a check.
    const practice = name === "grammar_practice";
    const rows = "M14 32 H22 M28 32 H36 M42 32 H50 M14 39 H22 M28 39 H36 M42 39 H50 M14 46 H22 M28 46 H34 M42 46 H48";
    return onWhite ? (
      <svg {...svg}>
        <rect x="6" y="16" width="52" height="40" rx="9" fill="#0A4FA0" />
        <rect x="6" y="11" width="52" height="40" rx="9" fill="#0071E3" />
        <rect x="12" y="17" width="12" height="8" rx="3" fill="#8FDBE8" />
        <rect x="26" y="17" width="12" height="8" rx="3" fill="#FF8A4C" />
        <rect x="40" y="17" width="12" height="8" rx="3" fill="#C364E0" />
        <path d={rows} stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" />
        {practice ? (
          <>
            <circle cx="50" cy="50" r="10" fill="#FF9500" />
            <path d="M45 50 L48.5 53.5 L55 46.5" stroke="#FFFFFF" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : null}
      </svg>
    ) : (
      <svg {...svg}>
        <rect x="6" y="16" width="52" height="40" rx="9" fill="#B9D2EE" />
        <rect x="6" y="11" width="52" height="40" rx="9" fill="#FFFFFF" />
        <rect x="12" y="17" width="12" height="8" rx="3" fill="#8FDBE8" />
        <rect x="26" y="17" width="12" height="8" rx="3" fill="#FF8A4C" />
        <rect x="40" y="17" width="12" height="8" rx="3" fill="#C364E0" />
        <path d={rows} stroke="#6DB2F7" strokeWidth="3" strokeLinecap="round" />
        {practice ? (
          <>
            <circle cx="50" cy="50" r="10" fill="#FFC83D" />
            <path d="M45 50 L48.5 53.5 L55 46.5" stroke="#232F4B" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          </>
        ) : null}
      </svg>
    );
  }

  if (name === "fitness_center") {
    return onWhite ? (
      <svg {...svg}>
        <g transform="rotate(-35 32 32)">
          <rect x="16" y="28.5" width="32" height="7" rx="3.5" fill="#232F4B" />
          <rect x="2" y="23" width="9" height="18" rx="4.5" fill="#0A4FA0" />
          <rect x="53" y="23" width="9" height="18" rx="4.5" fill="#0A4FA0" />
          <rect x="9" y="16" width="11" height="32" rx="5.5" fill="#0071E3" />
          <rect x="44" y="16" width="11" height="32" rx="5.5" fill="#0071E3" />
          <path
            d="M14.5 22 V30 M49.5 22 V30"
            stroke="#6DB2F7"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>
      </svg>
    ) : (
      <svg {...svg}>
        <g transform="rotate(-35 32 32)">
          <rect x="16" y="28.5" width="32" height="7" rx="3.5" fill="#FFFFFF" />
          <rect x="2" y="23" width="9" height="18" rx="4.5" fill="#FF9500" />
          <rect x="53" y="23" width="9" height="18" rx="4.5" fill="#FF9500" />
          <rect x="9" y="16" width="11" height="32" rx="5.5" fill="#FFC83D" />
          <rect x="44" y="16" width="11" height="32" rx="5.5" fill="#FFC83D" />
          <path
            d="M14.5 22 V30 M49.5 22 V30"
            stroke="#FFE7A3"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>
      </svg>
    );
  }

  return (
    <svg {...svg}>
      <rect x="11" y="7" width="43" height="51" rx="8" fill="#0A4FA0" />
      <rect x="17" y="46" width="34" height="8" rx="3" fill="#E3EEFB" />
      <rect x="11" y="7" width="43" height="42" rx="8" fill="#0071E3" />
      <path d="M19 7 H21 V49 H19 Q11 49 11 41 V15 Q11 7 19 7 Z" fill="#0A4FA0" />
      <path
        d="M29 38 L37.5 17 L46 38 M32.5 31 H42.5"
        stroke="#FFFFFF"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M40 46 H48 V61 L44 57.5 L40 61 Z" fill="#FF9500" />
    </svg>
  );
}

function PathCircle({
  icon,
  percent,
  partCount,
  partsDone,
  complete,
  locked,
  struggling,
  pulse,
}: {
  icon: string;
  percent: number;
  partCount: number;
  partsDone: number;
  complete: boolean;
  locked: boolean;
  struggling: boolean;
  /** The current open stop breathes its outer ring. */
  pulse: boolean;
}) {
  const ring = struggling ? "#ff9500" : "var(--path-node)";
  const glyph = (
    <LessonPathIcon name={icon} onWhite={!complete} className="relative h-10 w-10" />
  );

  if (locked) {
    return (
      <motion.span
        variants={LIP_6}
        className="relative flex h-[70px] w-[70px] items-center justify-center rounded-full border-t-2 border-white/70 bg-[#e2e8f0] text-[#94a3b8] shadow-[0_var(--lip,6px)_0_0_#cbd5e1]"
      >
        <span className="opacity-45 grayscale">{glyph}</span>
        <span className="absolute -top-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-[1.5px] border-[#e2e8f0] bg-white text-[#94a3b8] shadow-[0_2px_0_0_#cbd5e1]">
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 2.25A4.75 4.75 0 0 0 7.25 7v2.25H6.5A2.25 2.25 0 0 0 4.25 11.5v8A2.25 2.25 0 0 0 6.5 21.75h11a2.25 2.25 0 0 0 2.25-2.25v-8A2.25 2.25 0 0 0 17.5 9.25h-.75V7A4.75 4.75 0 0 0 12 2.25Zm3.25 7V7a3.25 3.25 0 0 0-6.5 0v2.25h6.5Z"
            />
          </svg>
        </span>
      </motion.span>
    );
  }

  if (complete) {
    return (
      <motion.span
        variants={LIP_7}
        className="relative flex h-[70px] w-[70px] items-center justify-center rounded-full border-t-2 border-white/40 bg-[var(--path-node)] text-white shadow-[0_var(--lip,7px)_0_0_var(--path-node-lip)]"
      >
        {glyph}
      </motion.span>
    );
  }

  const progress = (
    <ProgressRing
      percent={percent}
      parts={partCount}
      partsDone={partsDone}
      track="#e2e8f0"
      stroke={ring}
    />
  );

  return (
    <span
      className="relative flex h-[70px] w-[70px] items-center justify-center"
      style={RING_ROOM}
    >
      {pulse ? (
        <motion.span
          className="pointer-events-none absolute"
          style={RING_PLACE}
          initial={{ scale: 1 }}
          animate={{ scale: RING_PULSE_SCALE }}
          transition={RING_PULSE}
        >
          {progress}
        </motion.span>
      ) : (
        <span className="pointer-events-none absolute" style={RING_PLACE}>
          {progress}
        </span>
      )}
      <motion.span
        variants={LIP_6}
        className="relative flex h-[70px] w-[70px] items-center justify-center rounded-full border-t-2 border-white bg-white shadow-[0_var(--lip,6px)_0_0_#bec8d2]"
      >
        {glyph}
      </motion.span>
    </span>
  );
}

function lockedBubbleTitle(node: TrailNode): string {
  if (node.icon === "menu_book") return "Học từ vựng";
  if (node.icon === "fitness_center") return "Luyện tập";
  const title = node.primary?.trim();
  return title || "Bài học";
}

/** How far the card must slide so it stays on screen while the tail stays on the node. */
function lockedBubbleShift(anchor: HTMLElement): number {
  const rect = anchor.getBoundingClientRect();
  const bubbleWidth = Math.min(18.5 * 16, window.innerWidth - 32);
  const nodeCenter = rect.left + rect.width / 2;
  const idealLeft = nodeCenter - bubbleWidth / 2;
  const left = Math.min(Math.max(idealLeft, 16), window.innerWidth - 16 - bubbleWidth);
  return left - idealLeft;
}

/** Room the start card needs under or over a stop, including its tail. */
const START_CARD_PX = 188;
const START_CARD_WITH_CLASSMATES_PX = 236;

/** Pixels from the viewport top that the open Lektion must stay below. */
function stickyCover(): number {
  const header = document.querySelector<HTMLElement>("header");
  const banner = document.querySelector<HTMLElement>("[data-lesson-banner]");
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const bannerHeight = banner?.getBoundingClientRect().height ?? 0;
  return headerBottom + bannerHeight + 12;
}

/** The sticky lesson bar and the tab bar. The card stays between them. */
function bubbleLimits(): { top: number; bottom: number } {
  const nav = document.querySelector<HTMLElement>("nav[aria-label='Điều hướng chính']");
  const banner = document.querySelector<HTMLElement>("[data-lesson-banner]");
  return {
    top: banner?.getBoundingClientRect().bottom ?? 0,
    bottom: (nav?.getBoundingClientRect().top ?? window.innerHeight) - 8,
  };
}

/**
 * The card hangs under the stop. On the last stops there is no page left
 * below the tab bar, so the card opens above the stop instead of falling
 * off the screen.
 */
function bubbleSide(anchor: HTMLElement, cardHeight: number): "above" | "below" {
  const rect = anchor.getBoundingClientRect();
  const limits = bubbleLimits();
  const spaceBelow = limits.bottom - rect.bottom - 8;
  const spaceAbove = rect.top - limits.top - 8;
  if (spaceBelow >= cardHeight) return "below";
  if (spaceAbove >= cardHeight) return "above";
  return spaceAbove > spaceBelow ? "above" : "below";
}

export function LessonStartCard({
  title,
  exercise,
  detail,
  xp,
  classmates,
  href,
  onStart,
  arrowShift = 0,
  above = false,
}: {
  title: string;
  exercise: string;
  detail: string;
  xp: number | null;
  classmates: ClassmateFinish | null;
  href?: string;
  onStart?: () => void;
  /** Moves the tail back onto the node when the card itself is shifted. */
  arrowShift?: number;
  /** The card is above the stop, so the tail points down. */
  above?: boolean;
}) {
  const label = xp === null ? "BẮT ĐẦU" : `BẮT ĐẦU  +${xp} XP`;
  const buttonClass =
    "mt-3 flex h-12 w-full items-center justify-center rounded-xl bg-white text-[15px] font-extrabold tracking-[0.08em] text-[var(--path-accent)] shadow-[0_4px_0_0_#dbe7f0] transition-transform active:translate-y-0.5";
  return (
    <>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 12"
        className={`absolute h-3 w-6 -translate-x-1/2 ${above ? "-bottom-[11px]" : "-top-[11px]"}`}
        style={{ left: `calc(50% - ${arrowShift}px)` }}
      >
        <path
          d={above ? "M1.2 0 L12 10.8 L22.8 0 Z" : "M1.2 12 L12 1.2 L22.8 12 Z"}
          style={{ fill: "var(--path-accent)" }}
        />
      </svg>
      <div className="rounded-2xl bg-[var(--path-accent)] px-4 pt-3.5 pb-3.5 text-white">
        <p className="text-[17px] font-extrabold leading-6">{title}</p>
        <p className="mt-1 text-[15px] font-bold leading-5 text-white/80">{exercise}</p>
        <p className="text-[15px] font-bold leading-5 text-white/80">{detail}</p>
        {classmates ? <ClassmateFinishLine finish={classmates} /> : null}
        {href ? (
          <Link href={href} className={buttonClass}>
            {label}
          </Link>
        ) : (
          <button type="button" onClick={onStart} className={buttonClass}>
            {label}
          </button>
        )}
      </div>
    </>
  );
}

function StartNodeBubble({
  offer,
  classmates,
  shift,
  above,
  bubbleId,
  reduceMotion,
}: {
  offer: StartOffer;
  classmates: ClassmateFinish | null;
  shift: number;
  above: boolean;
  bubbleId: string;
  reduceMotion: boolean;
}) {
  const x = `calc(-50% + ${shift}px)`;
  const pop = reduceMotion
    ? { duration: 0.15 }
    : { type: "spring" as const, stiffness: 560, damping: 16, mass: 0.52 };
  const fromY = above ? 10 : -10;

  return (
    <motion.div
      id={bubbleId}
      role="dialog"
      aria-label={offer.title}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: fromY, scale: 0.82, x }}
      animate={{ opacity: 1, y: 0, scale: 1, x }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: above ? 6 : -6, scale: 0.9, x }}
      transition={pop}
      style={{
        transformOrigin: `calc(50% - ${shift}px) ${above ? "100%" : "0px"}`,
        filter: "drop-shadow(0 3px 0 rgba(3,105,161,0.35)) drop-shadow(0 10px 18px rgba(3,105,161,0.28))",
      }}
      className={`absolute left-1/2 z-30 w-[min(18.5rem,calc(100vw-2rem))] ${
        above ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]"
      }`}
    >
      <div className="relative w-full">
        <LessonStartCard
          title={offer.title}
          exercise={offer.exercise}
          detail={offer.detail}
          xp={offer.xp}
          classmates={classmates}
          href={offer.href}
          arrowShift={shift}
          above={above}
        />
      </div>
    </motion.div>
  );
}

const COURSE_ACCESS_LOCK =
  "Chờ giáo viên cấp quyền vào khóa học này.";
const TRIAL_LESSON_LOCK = "Bài này có trong khóa học đầy đủ. Nhắn cho NaNu để mở khóa.";
const TRIAL_ENDED_LOCK = "Thời gian học thử đã kết thúc. Nhắn cho NaNu để học tiếp.";

function LockedNodeBubble({
  title,
  message = "Hoàn thành các bài phía trên để mở khóa!",
  shift,
  above,
  bubbleId,
  reduceMotion,
}: {
  title: string;
  message?: string;
  shift: number;
  above: boolean;
  bubbleId: string;
  reduceMotion: boolean;
}) {
  const x = `calc(-50% + ${shift}px)`;
  const pop = reduceMotion
    ? { duration: 0.15 }
    : { type: "spring" as const, stiffness: 560, damping: 16, mass: 0.52 };
  const fromY = above ? 4 : -4;

  return (
    <motion.div
      id={bubbleId}
      initial={reduceMotion ? { opacity: 0, x } : { opacity: 0, scale: 0.42, y: fromY, x }}
      animate={reduceMotion ? { opacity: 1, x } : { opacity: 1, scale: 1, y: 0, x }}
      exit={
        reduceMotion
          ? { opacity: 0, x, transition: { duration: 0.12 } }
          : {
              opacity: 0,
              scale: 0.62,
              y: above ? 2 : -2,
              x,
              transition: { duration: 0.14, ease: "easeIn" },
            }
      }
      transition={pop}
      style={{
        transformOrigin: `calc(50% - ${shift}px) ${above ? "100%" : "0px"}`,
        filter:
          "drop-shadow(0 3px 0 rgba(0,0,0,0.05)) drop-shadow(0 10px 18px rgba(28,27,31,0.16))",
      }}
      className={`absolute left-1/2 z-30 w-[min(18.5rem,calc(100vw-2rem))] ${
        above ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]"
      }`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 12"
        className={`absolute h-3 w-6 -translate-x-1/2 ${above ? "-bottom-[11px]" : "-top-[11px]"}`}
        style={{ left: `calc(50% - ${shift}px)` }}
      >
        <path d={above ? "M1.2 0 L12 10.8 L22.8 0 Z" : "M1.2 12 L12 1.2 L22.8 12 Z"} fill="#ffffff" />
      </svg>
      <div className="rounded-2xl bg-white px-4 pt-3.5 pb-3.5">
        <p className="text-[17px] font-extrabold leading-6 text-[#4b4b4b]">{title}</p>
        <p className="mt-1 text-[15px] font-bold leading-5 text-[#777]">{message}</p>
        <div
          className="mt-3 flex h-12 items-center justify-center rounded-xl bg-[#e5e5e5] text-[15px] font-extrabold tracking-[0.14em] text-[#afafaf] shadow-[0_4px_0_0_#d1d1d1]"
          aria-hidden="true"
        >
          ĐÃ KHÓA
        </div>
      </div>
    </motion.div>
  );
}

function PathStop({
  node,
  classmates,
  locked,
  lockedMessage,
  guideLabel,
  bubbleOpen,
  onLockedPress,
  onDismiss,
  reduceMotion,
}: {
  node: TrailNode;
  classmates: ClassmateFinish | null;
  locked: boolean;
  lockedMessage?: string;
  guideLabel?: "Bắt đầu" | "Học tiếp" | null;
  bubbleOpen: boolean;
  onLockedPress: () => void;
  onDismiss: () => void;
  reduceMotion: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bubbleId = useId();
  const [wiggle, setWiggle] = useState(0);
  const [shift, setShift] = useState<number | null>(null);
  const [above, setAbove] = useState(false);
  const className =
    "flex max-w-[10.5rem] flex-col items-center rounded-full text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--path-accent)]";
  const press = {
    variants: PATH_TAP,
    initial: false,
    animate: "rest",
    whileTap: reduceMotion ? undefined : "pressed",
  } as const;
  const body = (
    <>
      <PathCircle
        icon={node.icon}
        percent={node.percent}
        partCount={node.partCount}
        partsDone={node.partsDone}
        complete={node.complete}
        locked={locked}
        struggling={node.struggling}
        pulse={!reduceMotion && guideLabel != null && !locked && !node.complete}
      />
      {node.primary ? (
        <span
          className={`mt-1.5 text-[12px] font-bold leading-4 ${
            locked ? "text-[#6e7881]" : node.complete ? "text-[#131b2e]" : "text-[var(--path-accent-deep)]"
          }`}
        >
          {node.primary}
        </span>
      ) : null}
      {node.secondary ? (
        <span
          className={`text-[11px] font-semibold leading-4 ${
            node.struggling && !locked ? "text-[#9a6700]" : "text-[#64748b]"
          }`}
        >
          {node.secondary}
        </span>
      ) : null}
    </>
  );

  const label = [guideLabel, locked ? `${node.label}, đã khóa` : node.label]
    .filter(Boolean)
    .join(", ");

  useLayoutEffect(() => {
    if (!bubbleOpen || !rootRef.current) {
      setShift(null);
      return;
    }
    const place = () => {
      if (!rootRef.current) return;
      setShift(lockedBubbleShift(rootRef.current));
      setAbove(
        bubbleSide(rootRef.current, classmates ? START_CARD_WITH_CLASSMATES_PX : START_CARD_PX) ===
          "above",
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [bubbleOpen, classmates]);

  useEffect(() => {
    if (!bubbleOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [bubbleOpen, onDismiss]);

  useEffect(() => {
    if (!bubbleOpen || shift == null || !rootRef.current) return;
    const card = document.getElementById(bubbleId);
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const limits = bubbleLimits();
    // The side was chosen from the card's height. A taller card, with classmate
    // faces on it, still has to clear the bar. Scroll only when the page can move.
    if (!above && rect.bottom > limits.bottom + 1) {
      const overflow = rect.bottom - limits.bottom;
      const room = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      if (room <= 0) return;
      window.scrollBy({
        top: Math.min(overflow, room),
        behavior: reduceMotion ? "auto" : "smooth",
      });
      return;
    }
    if (above && rect.top < limits.top - 1) {
      const overflow = limits.top - rect.top;
      if (window.scrollY <= 0) return;
      window.scrollBy({
        top: -Math.min(overflow, window.scrollY),
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }
  }, [above, bubbleId, bubbleOpen, reduceMotion, shift]);

  if (!locked && node.start) {
    return (
      <div ref={rootRef} className="relative">
        <motion.button
          type="button"
          aria-label={label}
          aria-expanded={bubbleOpen}
          aria-controls={bubbleOpen ? bubbleId : undefined}
          onClick={onLockedPress}
          className={className}
          {...press}
        >
          {body}
        </motion.button>
        <AnimatePresence>
          {bubbleOpen && shift != null ? (
            <StartNodeBubble
              offer={node.start}
              classmates={classmates}
              shift={shift}
              above={above}
              bubbleId={bubbleId}
              reduceMotion={reduceMotion}
            />
          ) : null}
        </AnimatePresence>
      </div>
    );
  }

  if (!locked && node.href) {
    return (
      <MotionLink href={node.href} aria-label={label} className={className} {...press}>
        {body}
      </MotionLink>
    );
  }

  if (!locked) {
    return (
      <div className={className} aria-label={label}>
        {body}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <motion.button
        type="button"
        aria-label={label}
        aria-expanded={bubbleOpen}
        aria-controls={bubbleOpen ? bubbleId : undefined}
        onClick={() => {
          if (!reduceMotion) setWiggle((count) => count + 1);
          onLockedPress();
        }}
        className={className}
        {...press}
      >
        <motion.span
          key={wiggle}
          className="flex flex-col items-center"
          initial={{ x: 0 }}
          animate={
            wiggle === 0 || reduceMotion ? { x: 0 } : { x: [0, -8, 7, -6, 5, -2, 0] }
          }
          transition={{ duration: 0.38, ease: "easeInOut" }}
        >
          {body}
        </motion.span>
      </motion.button>
      <AnimatePresence>
        {bubbleOpen && shift != null ? (
          <LockedNodeBubble
            title={lockedBubbleTitle(node)}
            message={lockedMessage}
            shift={shift}
            above={above}
            bubbleId={bubbleId}
            reduceMotion={reduceMotion}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

type OpenDictionary = {
  label: string;
  chapterKey: string;
  clips: SessionClip[] | null;
  error: boolean;
};

const SHEET_EASE = [0.32, 0.72, 0, 1] as const;
const SHEET_SLIDE = { duration: 0.45, ease: SHEET_EASE };

function LessonDictionaryModal({
  title,
  clips,
  error,
  slide,
  playableIds,
  onClose,
}: {
  title: string;
  clips: SessionClip[] | null;
  error: boolean;
  /** Phone: the sheet travels in from the right. Wider screens appear in place. */
  slide: boolean;
  /** Clips the learner has studied or passed in practice. Null until progress is known. */
  playableIds: ReadonlySet<string> | null;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [historyClose, setHistoryClose] = useState(false);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  useEffect(() => {
    // Deferred so Strict Mode's setup/cleanup/setup cycle pushes one entry.
    let pushed = false;
    const pushTimer = window.setTimeout(() => {
      const current = window.history.state;
      window.history.pushState(
        current == null ? { lessonDictionary: true } : { ...current, lessonDictionary: true },
        "",
      );
      pushed = true;
    }, 0);

    const onPopState = (event: PopStateEvent) => {
      if (!pushed) return;
      pushed = false;
      // Next.js reloads the page when a popstate entry was not created by the app router.
      event.stopImmediatePropagation();
      // Commit a zero-length exit before unmounting. The slide-out never
      // finishes during a history pop, which leaves the sheet mounted.
      document.body.style.overflow = "";
      setHistoryClose(true);
    };
    window.addEventListener("popstate", onPopState, true);

    return () => {
      window.clearTimeout(pushTimer);
      window.removeEventListener("popstate", onPopState, true);
      if (!pushed) return;
      pushed = false;
      const swallow = (event: PopStateEvent) => {
        event.stopImmediatePropagation();
        window.removeEventListener("popstate", swallow, true);
      };
      window.addEventListener("popstate", swallow, true);
      window.history.back();
    };
  }, [onClose]);

  useEffect(() => {
    if (!historyClose) return;
    onClose();
  }, [historyClose, onClose]);

  const dash = title.indexOf(" - ");
  const kicker = dash > 0 ? `${title.slice(0, dash)}, ${title.slice(dash + 3)}` : title;

  return (
    <motion.div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[#131b2e]/40 sm:items-center sm:p-6"
      role="presentation"
      onClick={onClose}
      initial={slide ? { x: "100%" } : false}
      animate={{ x: 0 }}
      exit={slide && !historyClose ? { x: "100%" } : { transition: { duration: 0 } }}
      transition={slide && !historyClose ? SHEET_SLIDE : { duration: 0 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="lesson-dictionary-title"
        className="flex h-dvh w-full max-w-lg flex-col overflow-hidden bg-[#fffdf7] shadow-2xl sm:h-[min(92dvh,860px)] sm:rounded-[28px]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <div className="sticky top-0 z-10 bg-gradient-to-b from-[#fffdf7] from-70% to-transparent px-2 pt-safe">
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="flex h-12 w-12 items-center justify-center rounded-full text-[#4b4b4b] transition-colors hover:bg-black/[0.04] active:scale-95"
            >
              <span className="material-symbols-outlined text-[26px]" aria-hidden="true">
                close
              </span>
            </button>
          </div>
          <div className="flex flex-col items-center px-6 pb-5">
            <ReadingPingu />
            <p className="mt-3 text-center text-[13px] font-extrabold tracking-[0.08em] text-[#4b4b4b] uppercase">
              {kicker}
            </p>
            <h2
              id="lesson-dictionary-title"
              className="mt-1 text-center text-[22px] font-extrabold tracking-tight text-[#3c3c3c]"
            >
              Từ vựng
            </h2>
          </div>
          <div className="mx-5 border-t-2 border-[#e5e5e5]" />
          <div className="px-5 pt-4">
            <p className="mb-3 text-[15px] font-extrabold tracking-[0.04em] text-[#1cb0f6] uppercase">
              Câu và từ
            </p>
            {error ? (
              <p className="px-2 py-8 text-center text-[15px] font-bold text-[#afafaf]">
                Không tải được từ vựng. Thử lại sau.
              </p>
            ) : clips == null ? (
              <div className="flex flex-col items-start gap-3" aria-hidden="true">
                {Array.from({ length: 5 }, (_, index) => (
                  <div
                    key={index}
                    className="h-16 animate-pulse rounded-2xl border-2 border-[#e5e5e5] bg-white shadow-[0_2px_0_0_#e5e5e5]"
                    style={{ width: `${68 - index * 6}%` }}
                  />
                ))}
              </div>
            ) : clips.length === 0 ? (
              <p className="px-2 py-8 text-center text-[15px] font-bold text-[#afafaf]">
                Chưa có từ vựng cho Lektion này.
              </p>
            ) : (
              <StudyClipList clips={clips} variant="tips" playableIds={playableIds ?? new Set()} />
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

/** Last stop on a path. Grey and locked until every lesson is finished, then gold. */
function FinishTrophy({
  title,
  subtitle,
  lockedText,
  earned,
}: {
  title: string;
  subtitle: string;
  lockedText: string;
  earned: boolean;
}) {
  return (
    <div
      className="flex flex-col items-center gap-2 text-center"
      aria-label={earned ? `${title}, đã đạt` : `${title}, chưa đạt`}
    >
      <span
        className={`relative flex h-[92px] w-[92px] items-center justify-center rounded-full border-t-2 ${
          earned
            ? "border-white/70 bg-[#ffc43a] text-[#684000] shadow-[0_7px_0_0_#e09412]"
            : "border-white/70 bg-[#e2e8f0] text-[#94a3b8] shadow-[0_7px_0_0_#cbd5e1]"
        }`}
      >
        <span
          className="material-symbols-outlined text-[44px]"
          style={{ fontVariationSettings: "'FILL' 1" }}
          aria-hidden="true"
        >
          trophy
        </span>
      </span>
      <span
        className={`text-[15px] font-extrabold leading-5 ${earned ? "text-[#131b2e]" : "text-[#6e7881]"}`}
      >
        {title}
      </span>
      <span className="max-w-[16rem] text-[13px] font-medium leading-5 text-[#6e7881]">
        {earned ? subtitle : lockedText}
      </span>
    </div>
  );
}

export default function LevelViewClient({
  level,
  chapters,
  cefrCatalog,
  unlockPath = false,
  courses,
  accessLocked = false,
  loadLessonDictionary,
  path = {},
  liveRound = null,
  onboarding = false,
  grammarWorld = null,
  sessionRating = null,
  trial = null,
}: {
  level: Level;
  chapters: Chapter[];
  cefrCatalog: readonly AdminCatalogCourse[];
  /** Skip the lesson and node sequence. Admins, and teachers on a granted course. */
  unlockPath?: boolean;
  courses: { levels: CourseMenuItem[]; interviews: CourseMenuItem[]; living?: CourseMenuItem[] };
  /** The learner has no course grant. The path is visible and every node is locked. */
  accessLocked?: boolean;
  loadLessonDictionary: (chapterSlug: string) => Promise<SessionClip[]>;
  path?: PathOptions;
  /** Open round found while rendering this page. The banner does not ask again until the tab returns. */
  liveRound?: LiveRound | null;
  /** The learner has not finished the first-run tour. Only CEFR level maps pass it. */
  onboarding?: boolean;
  /** The grammar world, for the portal button. Only CEFR level maps pass it. */
  grammarWorld?: GrammarWorldData | null;
  /** A class session the learner can rate now. Only CEFR level maps pass it. */
  sessionRating?: PendingRating | null;
  /** The learner's free trial, running or over. A1.1 map and locked Home only. */
  trial?: TrialView | null;
}) {
  const { data: session } = useSession();
  const userId = session?.user?.id ?? null;
  const theme = PATH_THEMES[path.theme ?? "level"];
  const containerRef = useRef<HTMLElement>(null);
  const [stuckLessonSlug, setStuckLessonSlug] = useState<string | null>(null);
  const dictionaryRequest = useRef(0);
  const [dictionary, setDictionary] = useState<OpenDictionary | null>(null);
  const [vocabListOpened, setVocabListOpened] = useState<boolean | null>(null);
  const [lockedBubbleId, setLockedBubbleId] = useState<string | null>(null);
  const [classmateLessons, setClassmateLessons] = useState<
    Record<string, { study?: ClassmateFinish; practice?: ClassmateFinish }>
  >({});
  const [returnSlug, setReturnSlug] = useState<string | null>(null);
  const [focusReady, setFocusReady] = useState(false);
  const shouldReduceMotion = useReducedMotion();
  const [mobileSheet, setMobileSheet] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setMobileSheet(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const sheetSlides = Boolean(dictionary) && mobileSheet && !shouldReduceMotion;
  // A transform on this wrapper makes the lesson bar stick to the wrapper
  // instead of the viewport. Keep the transform only while the sheet slides.
  const [pathShifted, setPathShifted] = useState(false);
  useEffect(() => {
    if (sheetSlides) setPathShifted(true);
  }, [sheetSlides]);
  const {
    progress,
    progressReady,
    completedLearnClipIdsFor,
    completedLearnRunClipIdsFor,
    learnRunClipOrderFor,
    learnRunCountFor,
    learnStudyRunCountFor,
    learnChapterCompleted,
    learnStudyCompleted,
    learnPracticePartKeysFor,
    learnGrammarPartKeysFor,
    reviewedLearnClipIdsFor,
    streakDays,
    settleStudyReviews,
    recordOnboarding,
  } = useProgress();
  const onboardingWanted = onboarding && !onboardingFinishedThisSession;
  /** Lektionen after the trial ones stay locked, whatever was finished before. */
  const isTrialLocked = (chapter: Chapter) =>
    trial?.status === "active" && !isTrialChapter(level.slug, chapter.slug);
  const trialChapters = trial
    ? chapters.filter((chapter) => isTrialChapter(level.slug, chapter.slug))
    : [];
  const trialLessonsDone = trialChapters.filter((chapter) =>
    learnChapterCompleted(progressKeyOf(chapter)),
  ).length;
  const trialWords = trialChapters.reduce(
    (sum, chapter) =>
      sum +
      dictionaryPlayableIds(progress, progressKeyOf(chapter), chapter.practiceClips ?? [], progressReady).size,
    0,
  );
  // Picked once per visit, when progress is known. The tour and the quest intro wait for it.
  const [trialScreen, setTrialScreen] = useState<TrialScreen | "checking" | null>(
    trial ? "checking" : null,
  );
  const [trialScores, setTrialScores] = useState<Omit<TrialResults, "words">>({ xp: null, accuracy: null });

  useEffect(() => {
    if (!trial || !progressReady || trialScreen !== "checking") return;
    const frame = window.requestAnimationFrame(() => {
      const seen = new Set<TrialScreen>();
      try {
        for (const screen of ["welcome", "congrats", "ended"] as const) {
          if (window.localStorage.getItem(trialSeenKey(trial, screen))) seen.add(screen);
        }
      } catch {
        // Storage can be blocked. The screen may show again on the next visit.
      }
      const next = trialScreenFor({ status: trial.status, lessonsDone: trialLessonsDone, seen });
      setTrialScreen(next);
      if (next !== "congrats" && next !== "ended") return;
      void readTrialScores()
        .then(setTrialScores)
        .catch(() => {
          // The two tiles keep their dash.
        });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [progressReady, trial, trialLessonsDone, trialScreen]);

  const closeTrialScreen = () => {
    if (trial && trialScreen && trialScreen !== "checking") {
      try {
        window.localStorage.setItem(trialSeenKey(trial, trialScreen), "1");
      } catch {
        // See above.
      }
    }
    setTrialScreen(null);
  };

  useEffect(() => {
    if (accessLocked || (path.theme ?? "level") !== "level") return;
    let cancelled = false;
    void fetch(`/api/classmates?level=${encodeURIComponent(level.slug)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { ready?: boolean; lessons?: unknown } | null) => {
        if (cancelled || !data?.ready || !data.lessons || typeof data.lessons !== "object") return;
        const lessons: Record<string, { study?: ClassmateFinish; practice?: ClassmateFinish }> = {};
        for (const [key, entry] of Object.entries(data.lessons as Record<string, unknown>)) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as { study?: unknown; practice?: unknown };
          const study = readClassmateFinish(record.study);
          const practice = readClassmateFinish(record.practice);
          if (!study && !practice) continue;
          lessons[key] = { ...(study ? { study } : {}), ...(practice ? { practice } : {}) };
        }
        setClassmateLessons(lessons);
      })
      .catch(() => {
        // The path still works. The start card just has no faces.
      });
    return () => {
      cancelled = true;
    };
  }, [accessLocked, level.slug, path.theme]);

  useEffect(() => {
    if (!userId) return;
    try {
      setVocabListOpened(window.localStorage.getItem(vocabListOpenedKey(userId)) === "1");
    } catch {
      setVocabListOpened(true);
    }
  }, [userId]);

  const markVocabListOpened = useCallback(() => {
    setVocabListOpened(true);
    if (!userId) return;
    try {
      window.localStorage.setItem(vocabListOpenedKey(userId), "1");
    } catch {
      // Storage can be blocked. The hint may show again on the next visit.
    }
  }, [userId]);
  const [tourPhase, setTourPhase] = useState<"checking" | "running" | "over">("checking");
  const tourMarks = onboardingWanted && tourPhase !== "over" && !accessLocked;

  // Hold the daily quest intro back until the trial screen and the tour are over.
  const introsHeld = trialScreen !== null || (onboardingWanted && tourPhase !== "over");
  useEffect(() => {
    if (!introsHeld) return;
    setOnboardingActive(true);
    return () => setOnboardingActive(false);
  }, [introsHeld]);

  // Once progress is known (the jump node needs it), start the tour only if
  // every step has its target. Otherwise log why and try again next visit.
  useEffect(() => {
    if (!onboardingWanted || !progressReady || tourPhase !== "checking" || trialScreen !== null) return;
    const frame = window.requestAnimationFrame(() => {
      const reasons = accessLocked
        ? [ONBOARDING_SKIP_REASON.noCourse]
        : onboardingSkipReasons(
            Object.fromEntries(
              (["course", "video", "study", "practice", "words", "jump"] as const).map((target) => [
                target,
                document.querySelector(`[data-tour="${target}"]`) !== null,
              ]),
            ) as Record<OnboardingTarget, boolean>,
            document.querySelector("[data-tour-lesson]") !== null,
          );
      if (reasons.length === 0) {
        setTourPhase("running");
        return;
      }
      recordOnboarding("skipped", reasons);
      setTourPhase("over");
      setOnboardingActive(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [accessLocked, onboardingWanted, progressReady, recordOnboarding, tourPhase, trialScreen]);

  const finishOnboarding = useCallback(() => {
    onboardingFinishedThisSession = true;
    setTourPhase("over");
    setOnboardingActive(false);
    recordOnboarding("completed");
    void fetch("/api/onboarding/complete", { method: "POST" }).catch(() => {
      // Not stamped: the server shows the tour once more on a later visit.
    });
  }, [recordOnboarding]);
  /** Practice parts per node for every trail Lektion of this level, by lesson id. */
  const pathNodeLayouts = useMemo(
    () =>
      new Map(
        cefrCatalog
          .find((entry) => entry.id === level.slug)
          ?.lessons.filter((lesson) => lesson.pathNodes)
          .map((lesson) => [lesson.id, lesson.practiceNodeParts] as const) ?? [],
      ),
    [cefrCatalog, level.slug],
  );
  // Open stages, by the progress key of the Lektion whose first practice node opened them.
  const worldView = useGrammarWorld(grammarWorld);
  const openWorldByLesson = useMemo(() => {
    const byLesson = new Map<string, WorldTopic[]>();
    if (!grammarWorld || accessLocked || !worldView.progressReady) return byLesson;
    for (const stage of worldView.views.flatMap((view) => view.stages)) {
      const gate = grammarWorld.gates[stage.topic.id];
      if (!gate || !stage.open) continue;
      byLesson.set(gate.progressKey, [...(byLesson.get(gate.progressKey) ?? []), stage.topic]);
    }
    return byLesson;
  }, [accessLocked, grammarWorld, worldView]);
  const worldAnchors = useMemo(
    () =>
      chapters.flatMap((chapter) => {
        const topics = openWorldByLesson.get(progressKeyOf(chapter));
        if (!topics?.length) return [];
        const firstId = firstOpenStage(worldView.views)?.id;
        const intro =
          worldView.progressReady && worldView.stars === 0
            ? topics.find((topic) => topic.id === firstId)
            : undefined;
        return [{ domId: `lesson-${chapter.slug}`, introTopicId: intro?.id ?? null }];
      }),
    [chapters, openWorldByLesson, worldView],
  );
  /** Grammar topics of every Lektion of this level, by lesson id. */
  const grammarLayouts = useMemo(
    () =>
      new Map(
        cefrCatalog
          .find((entry) => entry.id === level.slug)
          ?.lessons.map((lesson) => [lesson.id, lesson.grammarNodes ?? []] as const) ?? [],
      ),
    [cefrCatalog, level.slug],
  );
  const courseDetail = useMemo(() => {
    return projectStudentDetail(cefrCatalog, progress).courses.find(
      (entry) => entry.id === level.slug,
    );
  }, [cefrCatalog, level.slug, progress]);
  useEffect(() => {
    if (!progressReady) return;
    const course = cefrCatalog.find((entry) => entry.id === level.slug);
    if (!course) return;
    for (const lesson of course.lessons) {
      if (!lesson.learnKey || lesson.clips.length === 0) continue;
      settleStudyReviews(lesson.learnKey, lesson.clips);
    }
  }, [cefrCatalog, level.slug, progressReady, settleStudyReviews]);
  const lessonById = useMemo(
    () => new Map(courseDetail?.lessons.map((lesson) => [lesson.id, lesson]) ?? []),
    [courseDetail],
  );
  const completedLessonCount = chapters.filter(
    (chapter) => chapter.hasAudio !== false && learnChapterCompleted(progressKeyOf(chapter)),
  ).length;
  const overallPercent =
    chapters.length === 0 ? 0 : Math.round((completedLessonCount / chapters.length) * 100);

  // The tour points at the first open, unfinished Lektion.
  const tourLessonIndex = tourMarks
    ? chapters.findIndex(
        (chapter, index) =>
          chapter.hasAudio !== false &&
          !isTrialLocked(chapter) &&
          !learnChapterCompleted(progressKeyOf(chapter)) &&
          (unlockPath || !firstIncompletePrevious(index)),
      )
    : -1;

  function firstIncompletePrevious(index: number): Chapter | undefined {
    return chapters
      .slice(0, index)
      .find(
        (chapter) =>
          chapter.hasAudio !== false &&
          !learnChapterCompleted(progressKeyOf(chapter)),
      );
  }

  const resumeChapterSlug =
    chapters.find((chapter, index) => {
      if (chapter.hasAudio === false || isTrialLocked(chapter)) return false;
      if (learnChapterCompleted(progressKeyOf(chapter))) return false;
      if (firstIncompletePrevious(index)) return false;
      const clipCount = chapter.clipCount ?? 0;
      const startedCount = Math.min(
        clipCount,
        completedLearnRunClipIdsFor(progressKeyOf(chapter)).length,
      );
      return clipCount > 0 && startedCount > 0 && startedCount < clipCount;
    })?.slug ?? null;

  const currentChapterSlug =
    chapters.find((chapter, index) => {
      if (chapter.hasAudio === false || isTrialLocked(chapter)) return false;
      if (learnChapterCompleted(progressKeyOf(chapter))) return false;
      if (firstIncompletePrevious(index)) return false;
      return true;
    })?.slug ?? null;

  const vocabHintSlug =
    vocabListOpened === false && !accessLocked && !(onboardingWanted && tourPhase !== "over")
      ? vocabHintLessonSlug(
          chapters.map((chapter, index) => {
            const isAvailable = chapter.hasAudio !== false;
            const isCompleted = isAvailable && learnChapterCompleted(progressKeyOf(chapter));
            const gateChapter = firstIncompletePrevious(index);
            const isLocked =
              !accessLocked &&
              !unlockPath &&
              isAvailable &&
              !isCompleted &&
              Boolean(gateChapter);
            const isOpen = !accessLocked && isAvailable && !isLocked && !isTrialLocked(chapter);
            const lesson = lessonById.get(`${level.slug}-${chapter.slug}`);
            const hasList =
              isOpen &&
              (lesson?.activities.some(
                (activity) => lessonNodeFromActivityId(activity.id)?.kind === "study",
              ) ??
                false);
            return {
              slug: chapter.slug,
              hasList,
              current: chapter.slug === currentChapterSlug,
            };
          }),
        )
      : null;

  const lessonBanners = chapters.map((chapter, index) => {
    const isAvailable = chapter.hasAudio !== false;
    const isCompleted = isAvailable && learnChapterCompleted(progressKeyOf(chapter));
    const gateChapter = firstIncompletePrevious(index);
    const isLocked =
      !accessLocked && !unlockPath && isAvailable && !isCompleted && Boolean(gateChapter);
    const isOpen = !accessLocked && isAvailable && !isLocked && !isTrialLocked(chapter);
    const lesson = lessonById.get(`${level.slug}-${chapter.slug}`);
    const copy = lessonBannerCopy(level.level, chapter, lesson);
    return {
      slug: chapter.slug,
      chapter,
      kicker: copy.kicker,
      title: copy.title,
      vocab: lessonHasVocab(lesson, isOpen),
      tourWords: tourMarks && index === tourLessonIndex,
      hint: chapter.slug === vocabHintSlug,
    };
  });
  const tourBanner =
    tourMarks && tourLessonIndex >= 0 ? lessonBanners[tourLessonIndex] : undefined;
  const activeBanner =
    tourBanner ??
    lessonBanners.find((entry) => entry.slug === stuckLessonSlug) ??
    lessonBanners[0] ??
    null;

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("lektion");
    setReturnSlug(requested);
    setFocusReady(true);
  }, []);

  const focusSlug =
    (returnSlug && chapters.some((chapter) => chapter.slug === returnSlug)
      ? returnSlug
      : null) ?? resumeChapterSlug;
  const didScrollToFocus = useRef(false);

  useEffect(() => {
    if (!progressReady || !focusReady || didScrollToFocus.current) return;
    let cancelled = false;

    const scrollToFocus = () => {
      if (cancelled || didScrollToFocus.current) return;
      const guide = document.getElementById("path-continue");
      const lesson = focusSlug ? document.getElementById(`lesson-${focusSlug}`) : null;
      const target = guide ?? lesson;
      const openLesson = guide?.closest<HTMLElement>("li[id^='lesson-']") ?? lesson;
      if (!target) return;
      didScrollToFocus.current = true;
      let top =
        target.getBoundingClientRect().top +
        window.scrollY -
        window.innerHeight / 2 +
        target.offsetHeight / 2;
      // Centering the last stop pulls the first stop of that Lektion up through
      // the sticky bar. Keep the first stop below the bar when the last stop
      // still sits above the tab bar.
      if (guide && openLesson) {
        const cover = stickyCover();
        const firstStop = [...openLesson.querySelectorAll<HTMLElement>("ul > li")].find(
          (stop) => getComputedStyle(stop).position !== "absolute",
        );
        const anchor = firstStop ?? openLesson;
        const anchorTop = anchor.getBoundingClientRect().top + window.scrollY;
        const pinned = anchorTop - cover;
        if (top > pinned) {
          const nav = document.querySelector<HTMLElement>("nav[aria-label='Điều hướng chính']");
          const navTop = nav?.getBoundingClientRect().top ?? window.innerHeight;
          const continueBottom =
            guide.getBoundingClientRect().bottom - (pinned - window.scrollY);
          if (continueBottom <= navTop - 8) top = pinned;
        }
      }
      window.scrollTo({
        top: Math.max(0, top),
        behavior: shouldReduceMotion ? "auto" : "smooth",
      });
    };

    const frame = window.requestAnimationFrame(scrollToFocus);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [progressReady, focusReady, focusSlug, shouldReduceMotion]);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const nav = containerRef.current?.querySelector("header");
      const navBottom = nav?.getBoundingClientRect().bottom ?? 0;
      const line = navBottom + 92;
      let slug: string | null = null;
      for (const chapter of chapters) {
        const el = document.getElementById(`lesson-${chapter.slug}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= line) slug = chapter.slug;
      }
      setStuckLessonSlug((current) => (current === slug ? current : slug));
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [chapters]);

  const closeDictionary = useCallback(() => {
    dictionaryRequest.current += 1;
    setDictionary(null);
  }, []);

  const toggleLockedBubble = useCallback((id: string) => {
    setLockedBubbleId((current) => (current === id ? null : id));
  }, []);

  const dismissLockedBubble = useCallback((id: string) => {
    setLockedBubbleId((current) => (current === id ? null : current));
  }, []);

  const openDictionary = useCallback(
    (chapter: Chapter) => {
      const request = dictionaryRequest.current + 1;
      dictionaryRequest.current = request;
      const label = chapter.title ?? `${level.level} - ${chapter.label}`;
      const chapterKey = progressKeyOf(chapter);
      markVocabListOpened();
      setDictionary({ label, chapterKey, clips: null, error: false });
      void loadLessonDictionary(chapter.slug)
        .then((clips) => {
          if (dictionaryRequest.current !== request) return;
          setDictionary({ label, chapterKey, clips, error: false });
        })
        .catch(() => {
          if (dictionaryRequest.current !== request) return;
          setDictionary({ label, chapterKey, clips: null, error: true });
        });
    },
    [level.level, loadLessonDictionary, markVocabListOpened],
  );

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start start", "end start"],
  });

  const backgroundY = useTransform(scrollYProgress, [0, 1], ["0%", shouldReduceMotion ? "0%" : "50%"]);
  const opacity = useTransform(scrollYProgress, [0, 0.5], [1, shouldReduceMotion ? 1 : 0]);

  const itemVariants = {
    hidden: { opacity: 0, y: shouldReduceMotion ? 0 : 30 },
    visible: {
      opacity: 1,
      y: 0,
      transition: shouldReduceMotion ? { duration: 0 } : springTransition,
    },
  };

  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren: shouldReduceMotion ? 0 : 0.08,
        delayChildren: shouldReduceMotion ? 0 : 0.1,
      },
    },
  };

  const allLessonsDone =
    chapters.length > 0 &&
    chapters.every(
      (chapter) => chapter.hasAudio === false || learnChapterCompleted(progressKeyOf(chapter)),
    );

  return (
    <div className="contents" style={theme.vars as React.CSSProperties}>
    <motion.div
      className={`flex min-h-dvh w-full flex-1 flex-col ${dictionary ? "pointer-events-none" : ""}`}
      initial={false}
      animate={pathShifted ? { x: sheetSlides ? "-30%" : "0%" } : undefined}
      style={pathShifted ? undefined : { transform: "none" }}
      transition={sheetSlides || mobileSheet ? SHEET_SLIDE : { duration: 0 }}
      onAnimationComplete={() => {
        if (!sheetSlides) setPathShifted(false);
      }}
    >
    <main 
      ref={containerRef}
      data-layout="wide"
      className="relative flex w-full max-w-none flex-1 flex-col items-center bg-[#fbfbfd] min-h-dvh selection:bg-[#0066cc] selection:text-white overflow-x-clip"
      style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}
    >
      {/* Navigation Bar */}
      <header className="fixed top-0 left-0 z-50 w-full bg-[#fbfbfd]/80 pt-safe backdrop-blur-xl border-b border-black/[0.05]">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-6">
          <CourseMenu
            currentHref={path.courseHref ?? `/learn/${level.slug}`}
            levels={courses.levels}
            interviews={courses.interviews}
            living={courses.living}
          />
          <div className="flex items-center gap-2">
            <div
              className="flex items-center gap-1 rounded-full border border-black/[0.05] bg-white px-2.5 py-1 shadow-sm"
              aria-label={`Chuỗi ${streakDays} ngày`}
            >
              <span
                className="material-symbols-outlined text-[16px] text-[#ff9500]"
                style={{ fontVariationSettings: "'FILL' 1" }}
                aria-hidden="true"
              >
                local_fire_department
              </span>
              <span className="text-[13px] font-semibold text-[#1d1d1f]">
                {streakDays} ngày
              </span>
            </div>
            <TodayXpChip />
          </div>
        </div>
      </header>

      {/* Parallax Background Elements */}
      <motion.div 
        className="pointer-events-none absolute left-1/2 top-0 h-[800px] w-screen -translate-x-1/2 overflow-hidden"
        style={{ y: backgroundY, opacity }}
      >
        <div className="absolute -top-[20%] -left-[10%] h-[70%] w-[70vw] rounded-full bg-gradient-to-br from-blue-100/40 to-purple-100/40 blur-3xl" />
        <div className="absolute top-[10%] -right-[10%] h-[60%] w-[60vw] rounded-full bg-gradient-to-bl from-teal-100/30 to-blue-50/30 blur-3xl" />
      </motion.div>

      <section
        className="relative z-10 mx-auto flex w-full max-w-md flex-col gap-4 px-4 pt-[calc(3.5rem+env(safe-area-inset-top,0px)+1rem)] pb-[calc(7.5rem+env(safe-area-inset-bottom,0px))] sm:px-6"
        style={{ fontFamily: "var(--font-plus-jakarta-sans), 'Plus Jakarta Sans', sans-serif" }}
      >
        {trial ? <TrialStatusCard trial={trial} lessonsDone={trialLessonsDone} /> : null}
        {path.showBlitzrunde === false ? null : <BlitzrundeBanner initial={liveRound} />}
        {sessionRating && !accessLocked ? (
          <SessionRatingPrompt
            key={`${sessionRating.classKey}|${sessionRating.day}`}
            pending={sessionRating}
            blocked={onboardingWanted && tourPhase !== "over"}
          />
        ) : null}
        <motion.div
          initial={{ opacity: 0, y: shouldReduceMotion ? 0 : 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={shouldReduceMotion ? { duration: 0 } : { ...springTransition, delay: 0.1 }}
          className="relative w-full overflow-hidden rounded-2xl bg-gradient-to-br from-[var(--path-accent)] to-[var(--path-accent-light)] p-4 text-white shadow-[0_6px_0_0_var(--path-accent-deep)]"
        >
          <div className="relative z-10 flex flex-col gap-0.5">
            <span className={`flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider ${theme.muted}`}>
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                {path.kickerIcon ?? "school"}
              </span>
              {path.kicker ?? "Luyện tập theo trình độ"}
            </span>
            <h1 className="text-[20px] font-extrabold leading-7 text-white">
              {path.title ?? `Trình độ ${level.level}`}
            </h1>
            <p className={`mt-1 text-[14px] font-medium leading-5 ${theme.muted}`}>
              {path.description ??
                (chapters.length === 0
                  ? "Chưa có chương nào. Thêm Lektion trong chapters.json và file nội dung tương ứng."
                  : `Khám phá ${chapters.length} chương học được thiết kế tỉ mỉ giúp bạn làm chủ tiếng Đức.`)}
            </p>
          </div>
          <div className="relative z-10 mt-4 flex flex-col gap-1.5 border-t border-white/20 pt-3">
            <div className="flex items-center justify-between text-[12px] font-bold leading-4 text-white">
              <span className="flex items-center gap-1">
                <span
                  className="material-symbols-outlined text-[16px] text-amber-300"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                  aria-hidden="true"
                >
                  bolt
                </span>
                Tổng tiến độ
              </span>
              <span className={theme.soft}>{overallPercent}% hoàn thành</span>
            </div>
            <div
              className="h-3 w-full overflow-hidden rounded-full bg-black/20 p-0.5 shadow-inner"
              role="progressbar"
              aria-valuenow={overallPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Tổng tiến độ ${overallPercent}%`}
            >
              <div
                className="h-full rounded-full bg-amber-400 shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-all duration-700 ease-out"
                style={{ width: `${overallPercent}%` }}
              />
            </div>
          </div>
          <div className="pointer-events-none absolute -right-4 -bottom-6 text-white opacity-15">
            <span className="material-symbols-outlined text-[120px]" aria-hidden="true">
              {path.watermarkIcon ?? "flag_circle"}
            </span>
          </div>
        </motion.div>
        {activeBanner ? (
          <div
            data-lesson-banner=""
            className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] z-30"
          >
            <LessonStickyBanner
              kicker={activeBanner.kicker}
              title={activeBanner.title}
              showVocab={activeBanner.vocab}
              showHint={activeBanner.hint}
              tourWords={activeBanner.tourWords}
              reduceMotion={shouldReduceMotion === true}
              onVocab={() => openDictionary(activeBanner.chapter)}
            />
          </div>
        ) : null}
        <motion.ul
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-100px" }}
          className="flex flex-col gap-2"
        >
          {(() => {
            let continueGuideClaimed = false;
            // Only the next locked CEFR Lektion offers a jump, and only once progress is known.
            const jump =
              progressReady && !accessLocked && (path.theme ?? "level") === "level"
                ? jumpTarget(
                    chapters.map((chapter) => ({
                      playable: chapter.hasAudio !== false && !isTrialLocked(chapter),
                      done:
                        chapter.hasAudio !== false &&
                        learnChapterCompleted(progressKeyOf(chapter)),
                      clipCount: chapter.practiceClips?.length ?? chapter.clipCount ?? 0,
                    })),
                  )
                : null;
            const jumpFrom = jump ? chapters[jump.skipIndex] : undefined;
            // One wave runs through every Lektion, so each trail picks up where the last left off.
            let pathStep = 0;
            const poses = pathPoses(level.slug, chapters.length);
            return chapters.map((chapter, index) => {
            const isAvailable = chapter.hasAudio !== false;
            const chapterKey = progressKeyOf(chapter);
            const isCompleted = isAvailable && learnChapterCompleted(chapterKey);
            const gateChapter = firstIncompletePrevious(index);
            const isLocked =
              !accessLocked &&
              !unlockPath &&
              isAvailable &&
              !isCompleted &&
              Boolean(gateChapter);
            const isOpen = !accessLocked && isAvailable && !isLocked && !isTrialLocked(chapter);
            const tourLesson = index === tourLessonIndex;
            const tourClaimed = new Set<OnboardingTarget>();
            const lessonDetail = lessonById.get(`${level.slug}-${chapter.slug}`);
            const lessonHref = chapter.href ?? `/learn/${level.slug}/${chapter.slug}`;
            const practiceClips = chapter.practiceClips ?? [];
            const studyPart = nextStudyPart(
              practiceClips,
              reviewedLearnClipIdsFor(progressKeyOf(chapter)),
              learnStudyRunCountFor(progressKeyOf(chapter)),
            );
            const listeningPart = nextListeningPart(
              practiceClips,
              completedLearnClipIdsFor(progressKeyOf(chapter)),
              learnRunCountFor(progressKeyOf(chapter)),
              learnRunClipOrderFor(progressKeyOf(chapter)),
              completedLearnRunClipIdsFor(progressKeyOf(chapter)),
            );
            const studyPasses = learnStudyRunCountFor(progressKeyOf(chapter));
            const listeningPasses = learnRunCountFor(progressKeyOf(chapter));
            const studyStart = studyPart
              ? startOffer(
                  "Học từ vựng",
                  studyPart,
                  xpForFinishedPasses(studyPasses, STUDY_FIRST_PART_XP, STUDY_RERUN_PART_XP).xp,
                  studyPart.freshReplay ? `${lessonHref}/study?replay=1` : `${lessonHref}/study`,
                )
              : null;
            const practiceStart = listeningPart
              ? startOffer(
                  "Luyện tập",
                  listeningPart,
                  xpForFinishedPasses(
                    listeningPasses,
                    LISTENING_FIRST_PART_XP,
                    LISTENING_RERUN_PART_XP,
                  ).xp,
                  `${lessonHref}/practice`,
                )
              : null;
            const reviewedIds = reviewedLearnClipIdsFor(progressKeyOf(chapter));
            const completedIds = completedLearnClipIdsFor(progressKeyOf(chapter));
            const lessonId = `${level.slug}-${chapter.slug}`;
            const pathNodes = pathNodeLayouts.has(lessonId)
              ? lessonPathNodes(practiceClips, {
                  reviewedClipIds: reviewedIds,
                  completedClipIds: completedIds,
                  studyFinished: learnStudyCompleted(progressKeyOf(chapter)),
                  practiceFinished: isCompleted || listeningPasses > 0,
                  practiceParts: pathNodeLayouts.get(lessonId),
                  practicePartKeys: learnPracticePartKeysFor(progressKeyOf(chapter)),
                })
              : null;
            const nodes = lessonTrailNodes(
              lessonDetail,
              lessonHref,
              (videoId) =>
                `${lessonHref}/video?video=${encodeURIComponent(videoId)}`,
              (activityId) => {
                const grammarNode = grammarNodeFromActivityId(activityId);
                if (grammarNode) {
                  const layout = grammarLayouts
                    .get(lessonId)
                    ?.find((entry) => entry.topicId === grammarNode.topicId);
                  return layout
                    ? grammarStartOffer(
                        layout,
                        grammarNode.kind,
                        learnGrammarPartKeysFor(progressKeyOf(chapter)),
                        lessonHref,
                      )
                    : null;
                }
                const trailNode = lessonNodeFromActivityId(activityId);
                if (!trailNode) return null;
                if (!pathNodes) return trailNode.kind === "study" ? studyStart : practiceStart;
                const node = pathNodes.find(
                  (entry) => entry.kind === trailNode.kind && entry.node === trailNode.node,
                );
                if (!node) return null;
                return nodeStartOffer(
                  node,
                  node.kind === "study" ? reviewedIds : completedIds,
                  lessonHref,
                );
              },
            );
            const pathStart = pathStep;
            pathStep += nodes.length;
            const sectionTitle = lessonBanners[index]?.title ?? chapter.label;

            const lessonBubbleOpen = lockedBubbleId?.startsWith(`${chapter.slug}:`) ?? false;
            const pose = poses[index] ?? "tea";
            const pepTalk =
              isOpen && !isCompleted ? PEP_TALKS[`${level.slug}/${chapter.slug}`] : undefined;
            const bay = nodes.length > 0 ? pathWhiteSpace(nodes.length, pathStart) : null;
            const mascot = bay == null ? null : { index: bay.index, side: bay.side };

            return (
              <Fragment key={chapter.id}>
              {trial?.status === "active" && index === TRIAL_CHAPTER_SLUGS.length ? (
                <motion.li variants={itemVariants} className="py-4">
                  <TrialSignUpCard lessonsDone={trialLessonsDone} />
                </motion.li>
              ) : null}
              <motion.li
                id={`lesson-${chapter.slug}`}
                data-tour-lesson={tourLesson ? "" : undefined}
                variants={itemVariants}
                className={`flex scroll-mt-[calc(8.75rem+env(safe-area-inset-top,0px))] flex-col items-center ${
                  lessonBubbleOpen ? "relative z-20" : ""
                }`}
              >
                {index > 0 ? <LessonSectionTitle title={sectionTitle} /> : null}
                {nodes.length > 0 ? (
                  <ul className="relative isolate flex w-full flex-col items-center gap-3 py-3">
                    {jumpFrom && jump?.targetIndex === index ? (
                      <li
                        className="relative pt-14"
                        data-tour={tourMarks ? "jump" : undefined}
                        style={{ transform: `translateX(${pathShiftPx(pathStart)}px)` }}
                      >
                        <ContinueGuideBubble
                          label="Nhảy tới đây?"
                          reduceMotion={shouldReduceMotion === true}
                        />
                        <JumpNode
                          href={`/learn/${level.slug}/${jumpFrom.slug}/jump`}
                          label={`Nhảy tới ${chapter.label}: làm bài kiểm tra ${jumpFrom.label}`}
                          reduceMotion={shouldReduceMotion === true}
                        />
                      </li>
                    ) : null}
                    {pepTalk && mascot ? (
                      <PepTalk
                        text={pepTalk}
                        side={mascot.side}
                        reduceMotion={shouldReduceMotion === true}
                      />
                    ) : null}
                    {nodes.map((node, nodeIndex) => {
                      const bubbleId = `${chapter.slug}:${node.key}`;
                      const locked =
                        accessLocked ||
                        isTrialLocked(chapter) ||
                        trailNodeLocked(nodes, nodeIndex, isOpen, unlockPath);
                      const showGuide =
                        !continueGuideClaimed &&
                        !locked &&
                        !node.complete &&
                        !isVideoTrailNode(node);
                      if (showGuide) continueGuideClaimed = true;
                      const guideLabel = showGuide ? continueGuideLabel(node) : null;
                      const showMascot = mascot != null && nodeIndex === mascot.index;
                      const tourKind: OnboardingTarget | null = isVideoTrailNode(node)
                        ? "video"
                        : node.icon === "menu_book"
                          ? "study"
                          : node.icon === "fitness_center"
                            ? "practice"
                            : null;
                      const tourTarget =
                        tourLesson && tourKind && !tourClaimed.has(tourKind) ? tourKind : null;
                      if (tourTarget) tourClaimed.add(tourTarget);
                      return (
                        <li
                          key={node.key}
                          id={guideLabel ? "path-continue" : undefined}
                          data-tour={tourTarget ?? undefined}
                          data-pep-anchor={showMascot && pepTalk ? "" : undefined}
                          className={`${
                            lockedBubbleId === bubbleId ? "relative z-30" : "relative"
                          } ${guideLabel ? "pt-14" : ""}`}
                          style={{ transform: `translateX(${pathShiftPx(pathStart + nodeIndex)}px)` }}
                        >
                          {showMascot && mascot && !pepTalk ? (
                            <div
                              className="pointer-events-none absolute left-1/2 z-[-1]"
                              style={{
                                top: guideLabel ? "calc(3.5rem - 2px)" : "-2px",
                                transform: `translateX(calc(-50% + ${
                                  (mascot.side === "left" ? -PATH_MASCOT_PX : PATH_MASCOT_PX) -
                                  pathShiftPx(pathStart + nodeIndex)
                                }px))`,
                              }}
                              aria-hidden="true"
                            >
                              <ChillPingu pose={pose} locked={!isOpen} />
                            </div>
                          ) : null}
                          {guideLabel ? (
                            <ContinueGuideBubble
                              label={guideLabel}
                              reduceMotion={shouldReduceMotion === true}
                            />
                          ) : null}
                          <PathStop
                            node={node}
                            classmates={
                              node.finishSide
                                ? (classmateLessons[chapterKey]?.[node.finishSide] ?? null)
                                : null
                            }
                            locked={locked}
                            lockedMessage={
                              accessLocked
                                ? trial
                                  ? TRIAL_ENDED_LOCK
                                  : COURSE_ACCESS_LOCK
                                : isTrialLocked(chapter)
                                  ? TRIAL_LESSON_LOCK
                                  : undefined
                            }
                            guideLabel={guideLabel}
                            bubbleOpen={lockedBubbleId === bubbleId}
                            onLockedPress={() => toggleLockedBubble(bubbleId)}
                            onDismiss={() => dismissLockedBubble(bubbleId)}
                            reduceMotion={shouldReduceMotion === true}
                          />
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </motion.li>
              </Fragment>
            );
            });
          })()}
          {path.finish ? (
            <motion.li variants={itemVariants} className="flex flex-col items-center gap-2 pt-2">
              <FinishTrophy
                title={path.finish.title}
                subtitle={path.finish.subtitle}
                lockedText={path.finish.lockedText}
                earned={!accessLocked && allLessonsDone}
              />
            </motion.li>
          ) : null}
        </motion.ul>
      </section>
    </main>
    <BottomNav />
    {grammarWorld && !accessLocked && openWorldByLesson.size > 0 ? (
      <GrammarPortal
        data={grammarWorld}
        from={`/learn/${level.slug}`}
        anchors={worldAnchors}
      />
    ) : null}
    </motion.div>
    <AnimatePresence>
      {trial && trialScreen && trialScreen !== "checking" ? (
        <TrialOverlay
          key={trialScreen}
          screen={trialScreen}
          trial={trial}
          lessonsDone={trialLessonsDone}
          results={{ ...trialScores, words: trialWords }}
          onClose={closeTrialScreen}
        />
      ) : null}
    </AnimatePresence>
    {tourPhase === "running" && tourMarks ? (
      <OnboardingTour onFinish={finishOnboarding} />
    ) : null}
    <AnimatePresence>
      {dictionary ? (
        <LessonDictionaryModal
          key="lesson-dictionary"
          title={dictionary.label}
          clips={dictionary.clips}
          error={dictionary.error}
          slide={mobileSheet && !shouldReduceMotion}
          playableIds={
            dictionary.clips == null
              ? null
              : dictionaryPlayableIds(progress, dictionary.chapterKey, dictionary.clips, progressReady)
          }
          onClose={closeDictionary}
        />
      ) : null}
    </AnimatePresence>
    </div>
  );
}
