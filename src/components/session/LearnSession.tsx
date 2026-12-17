"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SessionCourse } from "@/lib/session-course";
import type { SessionClip } from "@/lib/content";
import { AudioPlayerCard } from "@/components/session/AudioPlayerCard";
import { DictationInputCard } from "@/components/session/DictationInputCard";
import { SentenceOrderCard } from "@/components/session/SentenceOrderCard";
import { McCard } from "@/components/session/McCard";
import { McFeedbackCard } from "@/components/session/McFeedbackCard";
import { PairingCard } from "@/components/session/PairingCard";
import { TableFillCard } from "@/components/session/grammar/TableFillCard";
import { FeedbackSheet, SheetLine, praiseFor } from "@/components/session/FeedbackSheet";
import { checkTableFill } from "@/lib/grammar-node";
import { lessonConjugation, lessonConjugationLabel } from "@/lib/conjugation";
import { NumberInputCard } from "@/components/session/NumberInputCard";
import { checkNumberAnswer } from "@/lib/living-content";
import {
  catalogCompletedCount,
  clipsInStoredOrder,
  currentLessonNode,
  firstIncompletePartIndex,
  lessonPathNodeLocked,
  lessonPathNodes,
  nextNodePart,
  learnQueue,
  openListeningParts,
  preservedReviewOrder,
  sameClipOrderSet,
  requeueMissedClip,
  splitListeningParts,
  withFinishedCatalogClips,
  dropStreakForUnfinishedSession,
} from "@/lib/progress";
import { isAdminUser } from "@/lib/admins";
import { useProgress } from "@/lib/useProgress";
import {
  buildListeningRunRecord,
  clipResultsForCardDeck,
  missedAttempt,
  submitListeningRun,
  submitPartLeft,
  submitPartStart,
  type MissedAnswers,
  type MissedAttempt,
} from "@/lib/listening-runs";
import type { CardKind } from "@/lib/card-kinds";
import { checkOrder, statsCardKind, type PracticeCard } from "@/lib/sentence-order";
import { dealPracticePart } from "@/lib/practice-deck";
import { practiceNodeDecks, practicePartLayout } from "@/lib/practice-node";
import { checkMc, type McResult } from "@/lib/multiple-choice";
import type { PairingResult } from "@/lib/pairing";
import { scoreAttempt, type ScoreResult } from "@/lib/scoring";
import { playCelebrationSound, playHeartLostSound, playSuccessSound } from "@/lib/sfx";
import { ComboBurst } from "@/components/session/ComboBurst";
import { FeedbackResultCard } from "@/components/session/FeedbackResultCard";
import { PartCompleteScreen } from "@/components/session/PartCompleteScreen";
import { PartHearts } from "@/components/session/PartHearts";
import { QuitDialog } from "@/components/session/QuitDialog";
import { SessionContentSkeleton } from "@/components/RouteLoading";
import { chunkyButton } from "@/components/chunkyButton";
import { FOCUS_RING } from "@/lib/keyboard";
import type { QuestUpdate } from "@/lib/quests";

type LearnSessionProps = {
  course: SessionCourse;
  clips: SessionClip[];
  nextChapterHref: string;
  hasNextChapter: boolean;
  /**
   * Trail node to play on a CEFR Lektion. Only that node's parts are played,
   * one part per visit. Leave it out for a lesson that is one Practice node.
   */
  node?: number | "current";
  /** Open this node's parts even when earlier nodes are unfinished. */
  unlockPath?: boolean;
};

const LISTENING_HEARTS = 3;
/** Every this many first-try answers in a row plays the full-screen burst. */
const COMBO_BURST_EVERY = 5;
const PRACTICE_FOCUS_KEY = "nanu-focus-luyen-nghe";
const pendingRunOrders = new Map<string, string[]>();
const replacementRunOrders = new Map<string, string[]>();

type PartSummary = {
  questionCount: number;
  accuracy: number;
  elapsedMs: number;
  failed: boolean;
  xp: number | null;
  xpKind: string | null;
  xpPending: boolean;
  quests: QuestUpdate | null;
  totalXp: number | null;
};

function freshRunOrder(chapterSlug: string, clips: readonly SessionClip[]): string[] {
  const order = learnQueue(clips, [], true).map((clip) => clip.id);
  pendingRunOrders.set(chapterSlug, order);
  return order;
}

function stableRunOrder(chapterSlug: string, clips: readonly SessionClip[]): string[] {
  const pending = pendingRunOrders.get(chapterSlug);
  if (pending && sameClipOrderSet(clips, pending)) return pending;
  return freshRunOrder(chapterSlug, clips);
}

export function LearnSession({
  course,
  clips,
  node,
  unlockPath = false,
}: LearnSessionProps) {
  const router = useRouter();
  const { data: authSession, status } = useSession();
  const [partClips, setPartClips] = useState<SessionClip[] | null>(null);
  const [partCards, setPartCards] = useState<PracticeCard<SessionClip>[] | null>(null);
  const [partNumber, setPartNumber] = useState(1);
  const [partCount, setPartCount] = useState(0);
  const [clipIndex, setClipIndex] = useState(0);
  const [scoreResult, setScoreResult] = useState<ScoreResult | null>(null);
  const [mcResult, setMcResult] = useState<McResult | null>(null);
  const [pairingResult, setPairingResult] = useState<PairingResult | null>(null);
  const [tableResult, setTableResult] = useState<ReturnType<typeof checkTableFill> | null>(null);
  const [draft, setDraft] = useState("");
  /** Bumped per card attempt so a requeued card that lands on the same index still remounts. */
  const [attempt, setAttempt] = useState(0);
  const [summary, setSummary] = useState<PartSummary | null>(null);
  const [heartsLeft, setHeartsLeft] = useState(LISTENING_HEARTS);
  const [breakingIndex, setBreakingIndex] = useState<number | null>(null);
  const [combo, setCombo] = useState(0);
  /** Burst on screen: an in-a-row milestone or a flawless part, with an id so back-to-back bursts remount. */
  const [comboBurst, setComboBurst] = useState<{ count: number; perfect: boolean; id: number } | null>(
    null,
  );
  const [quitOpen, setQuitOpen] = useState(false);
  const [phase, setPhase] = useState<"practice" | "complete" | "leaving">("practice");
  /** Part of a finished node this visit replays. Null on a first pass. */
  const [replayPart, setReplayPart] = useState<number | null>(null);
  /** Lesson-wide part numbers of the node being played. */
  const [nodeRange, setNodeRange] = useState<{ first: number; last: number } | null>(null);
  /** This part completes the last clip of the Lektion. */
  const [partFinishesLesson, setPartFinishesLesson] = useState(false);
  /** Trail practice part being played: its saved key and the clips finishing it completes. */
  const [nodePart, setNodePart] = useState<{ key: string; completes: string[] } | null>(null);
  const comboCountedKeyRef = useRef<string | null>(null);
  const initializedSourceRef = useRef("");
  const committedRef = useRef(false);
  const leftRecordedRef = useRef(false);
  const completingRef = useRef(false);
  const failedRef = useRef(false);
  const partStartedAtRef = useRef(0);
  /** Sent when the part opens and reused as the run id, so admin stats can see who left. */
  const partAttemptIdRef = useRef<string | null>(null);
  const missedClipIdsRef = useRef(new Set<string>());
  const missedKindsRef = useRef(new Map<string, Set<CardKind>>());
  const missedAnswersRef = useRef(new Map<string, MissedAnswers>());
  const missedCardKeysRef = useRef(new Set<string>());
  const pairingSolvedKeyRef = useRef<string | null>(null);

  const {
    completedLearnClipIdsFor,
    completedLearnRunClipIdsFor,
    learnRunClipOrderFor,
    learnPracticePartKeysFor,
    learnChapterCompleted,
    learnStudyCompleted,
    learnRunCountFor,
    reviewedLearnClipIdsFor,
    progressReady,
    absorbLessonClips,
    markLearnChapterDone,
    setLearnRunOrder,
    commitLearnListeningPart,
    dropUnfinishedSessionStreak,
    recordWrongAttempt,
    recordLeftSession,
    streakDays,
    progress,
  } = useProgress();
  const chapterProgressKey = course.progressKey;
  /** Set when "Phần tiếp theo" is pressed, so the reload cannot keep part 1. */
  const advancePartRef = useRef<number | null>(null);
  const lessonKey = course.lessonKey;
  const pathHref = course.pathHref;
  const completedIds = completedLearnClipIdsFor(chapterProgressKey);
  const runCompletedIds = completedLearnRunClipIdsFor(chapterProgressKey);
  const runOrder = learnRunClipOrderFor(chapterProgressKey);
  const chapterMarkedDone = learnChapterCompleted(chapterProgressKey);
  const adminBypass =
    unlockPath || (status === "authenticated" && isAdminUser(authSession?.user ?? {}));
  const nodeMode = node !== undefined;
  const reviewedIds = reviewedLearnClipIdsFor(chapterProgressKey);
  const studyFinished = learnStudyCompleted(chapterProgressKey);
  const practiceFinished = chapterMarkedDone || learnRunCountFor(chapterProgressKey) > 0;
  const practicePartKeys = learnPracticePartKeysFor(chapterProgressKey);
  const nodeDecks = useMemo(
    () => (nodeMode ? practiceNodeDecks(lessonKey, clips) : null),
    [nodeMode, lessonKey, clips],
  );
  const nodeLayout = useMemo(() => (nodeDecks ? practicePartLayout(nodeDecks) : null), [nodeDecks]);
  const pathNodes = nodeLayout
    ? lessonPathNodes(clips, {
        reviewedClipIds: reviewedIds,
        completedClipIds: completedIds,
        studyFinished,
        practiceFinished,
        practiceParts: nodeLayout,
        practicePartKeys,
      })
    : null;
  const practiceNodeCount = pathNodes?.filter((entry) => entry.kind === "practice").length ?? 0;
  const nodeNumber = !pathNodes
    ? null
    : node === "current" || node === undefined
      ? currentLessonNode(pathNodes, "practice")
      : Math.min(Math.max(1, node), Math.max(1, practiceNodeCount));
  const practiceNode =
    pathNodes?.find((entry) => entry.kind === "practice" && entry.node === nodeNumber) ?? null;
  // Before nodes, practice opened only after the whole study pass. On the trail,
  // a node opens once every node before it is done; a finished node can always replay.
  const practiceLocked =
    status !== "loading" &&
    !adminBypass &&
    clips.length > 0 &&
    (pathNodes && nodeNumber != null
      ? !practiceNode?.done && lessonPathNodeLocked(pathNodes, "practice", nodeNumber)
      : !studyFinished);
  const reviewedKey = reviewedIds.join("\n");
  const completedKey = completedIds.join("\n");
  const runCompletedKey = runCompletedIds.join("\n");
  const runOrderKey = runOrder.join("\n");
  const practicePartKeysKey = practicePartKeys.join("\n");
  const clipKey = clips.map((clip) => `${clip.id}\t${clip.script}`).join("\n");

  /** Logs the opened part for the admin difficulty stats and returns its attempt id. */
  const logPartStart = (playPart: number, lessonParts: number, cardCount: number): string | null => {
    if (status !== "authenticated" || cardCount <= 0 || lessonParts < playPart) return null;
    const id = crypto.randomUUID();
    submitPartStart({ id, lessonKey, partNumber: playPart, partCount: lessonParts, cardCount });
    return id;
  };

  // One part per visit. Ordered on the first pass, shuffled once per review run.
  // Clip progress is written only when the part ends, so leaving early restarts it.
  useEffect(() => {
    if (!progressReady || !practiceLocked) return;
    router.replace(pathHref);
  }, [progressReady, practiceLocked, router, pathHref]);

  useEffect(() => {
    if (status === "loading" || !progressReady || practiceLocked) return;
    if (phase !== "practice") return;
    if (
      clipIndex !== 0 ||
      scoreResult !== null ||
      mcResult !== null ||
      pairingResult !== null ||
      tableResult !== null ||
      draft.length > 0
    ) {
      return;
    }

    if (clips.length === 0) {
      if (initializedSourceRef.current === "empty") return;
      initializedSourceRef.current = "empty";
      setPartClips([]);
      setPartCards([]);
      setPartCount(0);
      setPartNumber(1);
      return;
    }

    const clipIds = clips.map((clip) => clip.id);
    const absorbedCompleted = withFinishedCatalogClips(
      clipIds,
      completedIds,
      chapterMarkedDone,
    );
    absorbLessonClips(chapterProgressKey, clipIds);


    const catalogDone =
      chapterMarkedDone ||
      catalogCompletedCount(clips, absorbedCompleted) >= clips.length;
    if (catalogDone && !chapterMarkedDone) {
      markLearnChapterDone(chapterProgressKey);
    }

    if (nodeMode) {
      if (!practiceNode || !pathNodes || !nodeDecks) return;
      const first = practiceNode.firstPart;
      const last = first + practiceNode.parts.length - 1;
      // A finished node starts at part 1 every time. Later parts of this visit
      // stay in replayPart. The next review starts at part 1 again.
      const open = replayPart == null ? nextNodePart(practiceNode, absorbedCompleted) : null;
      const replaying = replayPart != null || open == null;
      const advanced = advancePartRef.current;
      const playPart = replaying ? (advanced ?? replayPart ?? first) : open.partNumber;
      if (advanced != null && advanced === playPart) advancePartRef.current = null;
      const partIndex = playPart - first;
      const layoutPart = practiceNode.practiceParts?.[partIndex];
      const nextPartClips = practiceNode.parts[partIndex] ?? [];
      const nextPartCards = nodeDecks[practiceNode.node - 1]?.[partIndex] ?? [];
      const completes = layoutPart?.completes ?? [];
      const doneAfter = new Set([...absorbedCompleted, ...completes]);
      const finishesLesson =
        !replaying && !chapterMarkedDone && clipIds.every((id) => doneAfter.has(id));
      const signature = [
        "node",
        String(practiceNode.node),
        replaying ? "replay" : "first",
        String(playPart),
        layoutPart?.key ?? "",
      ].join("~");
      if (initializedSourceRef.current === signature) return;

      initializedSourceRef.current = signature;
      partStartedAtRef.current = Date.now();
      partAttemptIdRef.current = logPartStart(playPart, practiceNode.lessonPartCount, nextPartCards.length);
      committedRef.current = false;
      completingRef.current = false;
      leftRecordedRef.current = false;
      missedClipIdsRef.current = new Set();
      missedKindsRef.current = new Map();
      missedAnswersRef.current = new Map();
      missedCardKeysRef.current = new Set();
      pairingSolvedKeyRef.current = null;
      failedRef.current = false;
      comboCountedKeyRef.current = null;
      setSummary(null);
      setHeartsLeft(LISTENING_HEARTS);
      setBreakingIndex(null);
      setCombo(0);
      setQuitOpen(false);
      setReplayPart(replaying ? playPart : null);
      setNodeRange({ first, last });
      setPartFinishesLesson(finishesLesson);
      setNodePart(layoutPart ? { key: layoutPart.key, completes } : null);
      setPartClips(nextPartClips);
      // Cards come from the node's seeded deck, so the server can deal the same part.
      setPartCards(nextPartCards);
      setPartNumber(playPart);
      setPartCount(practiceNode.lessonPartCount);
      setClipIndex(0);
      setScoreResult(null);
      setMcResult(null);
      setPairingResult(null);
      setTableResult(null);
      setDraft("");
      return;
    }

    const review = catalogDone;
    let order = runOrder;
    let doneIds = review ? runCompletedIds : absorbedCompleted;

    if (review && !sameClipOrderSet(clips, order)) {
      const preserved = preservedReviewOrder(clipIds, order, absorbedCompleted);
      if (preserved) {
        order = preserved;
      } else {
        order = stableRunOrder(chapterProgressKey, clips);
        setLearnRunOrder(chapterProgressKey, order);
        doneIds = [];
      }
    }

    let ordered = review ? clipsInStoredOrder(clips, order) : clips;
    let parts = splitListeningParts(ordered);
    let partIndex = firstIncompletePartIndex(parts, doneIds);
    let partNumber = partIndex + 1;
    let listeningPartCount = parts.length;
    if (!review) {
      const open = openListeningParts(ordered, doneIds);
      parts = open.parts;
      partIndex = 0;
      partNumber = open.partNumber;
      listeningPartCount = open.partCount;
    }

    if (review && partIndex < 0) {
      const staleKey = `${chapterProgressKey}:${order.join("|")}`;
      let nextOrder = replacementRunOrders.get(staleKey);
      if (!nextOrder) {
        pendingRunOrders.delete(chapterProgressKey);
        nextOrder = freshRunOrder(chapterProgressKey, clips);
        replacementRunOrders.set(staleKey, nextOrder);
      }
      order = nextOrder;
      setLearnRunOrder(chapterProgressKey, order);
      doneIds = [];
      ordered = clipsInStoredOrder(clips, order);
      parts = splitListeningParts(ordered);
      partIndex = 0;
      partNumber = 1;
      listeningPartCount = parts.length;
    }

    if (partIndex < 0) partIndex = 0;

    const signature = [
      review ? "review" : "first",
      String(partIndex),
      String(partNumber),
      String(listeningPartCount),
      ordered.map((clip) => clip.id).join("|"),
      doneIds.join("|"),
    ].join("~");
    if (initializedSourceRef.current === signature) return;

    const nextPartClips = parts[partIndex] ?? [];
    const nextPartCards = dealPracticePart(nextPartClips, clips);
    initializedSourceRef.current = signature;
    partStartedAtRef.current = Date.now();
    partAttemptIdRef.current = logPartStart(partNumber, listeningPartCount, nextPartCards.length);
    leftRecordedRef.current = false;
    missedClipIdsRef.current = new Set();
    missedKindsRef.current = new Map();
    missedAnswersRef.current = new Map();
    missedCardKeysRef.current = new Set();
    pairingSolvedKeyRef.current = null;
    failedRef.current = false;
    comboCountedKeyRef.current = null;
    setHeartsLeft(LISTENING_HEARTS);
    setBreakingIndex(null);
    setCombo(0);
    setQuitOpen(false);
    setPartClips(nextPartClips);
    setPartCards(nextPartCards);
    setPartNumber(partNumber);
    setPartCount(listeningPartCount);
    setClipIndex(0);
    setScoreResult(null);
    setMcResult(null);
    setPairingResult(null);
    setTableResult(null);
    setDraft("");
  }, [
    status,
    phase,
    clipIndex,
    scoreResult,
    mcResult,
    pairingResult,
    tableResult,
    draft,
    clipKey,
    chapterProgressKey,
    chapterMarkedDone,
    completedKey,
    runCompletedKey,
    runOrderKey,
    reviewedKey,
    practicePartKeysKey,
    replayPart,
    nodeMode,
    node,
    absorbLessonClips,
    markLearnChapterDone,
    setLearnRunOrder,
  ]);

  useEffect(() => {
    if (breakingIndex === null) return;
    const timeout = window.setTimeout(() => setBreakingIndex(null), 560);
    return () => window.clearTimeout(timeout);
  }, [breakingIndex]);

  const currentCard = partCards?.[clipIndex];
  const currentClip = currentCard?.clip;
  const currentConjugation = currentClip ? lessonConjugation(currentClip) : null;
  const cardKey = `${currentCard?.key ?? currentClip?.id}-${attempt}`;
  const ready = partCards !== null;
  const isPerfect =
    scoreResult?.accuracy === 100 ||
    mcResult?.accuracy === 100 ||
    pairingResult?.accuracy === 100 ||
    tableResult?.accuracy === 100;
  const isLastPart = nodeMode ? partFinishesLesson : partCount > 0 && partNumber >= partCount;
  const failedRun = summary?.failed === true;
  const showHearts = Boolean(partCards && partCards.length > 0 && phase === "practice");
  const losesStreakOnQuit = useMemo(
    () => dropStreakForUnfinishedSession(progress, chapterProgressKey).streakDays < streakDays,
    [progress, chapterProgressKey, streakDays],
  );
  const progressTotal = partCards?.length ?? 0;
  const progressFill =
    progressTotal <= 0 ? 0 : Math.min(1, (clipIndex + (isPerfect ? 1 : 0)) / progressTotal);
  const clipsDone = Math.min(progressTotal, clipIndex + (isPerfect ? 1 : 0));
  const leaveStateRef = useRef({
    record: false,
    lessonKey,
    partNumber,
    partCount,
    clipsDone: 0,
    clipCount: 0,
    startedAt: 0,
    attemptId: null as string | null,
  });
  useLayoutEffect(() => {
    leaveStateRef.current = {
      record:
        ready &&
        phase === "practice" &&
        !committedRef.current &&
        partStartedAtRef.current > 0 &&
        progressTotal > 0 &&
        partCount > 0,
      lessonKey,
      partNumber,
      partCount,
      clipsDone,
      clipCount: progressTotal,
      startedAt: partStartedAtRef.current,
      attemptId: partAttemptIdRef.current,
    };
  });
  const recordLeftSessionRef = useRef(recordLeftSession);
  useLayoutEffect(() => {
    recordLeftSessionRef.current = recordLeftSession;
  });
  const noteLeftSession = () => {
    const state = leaveStateRef.current;
    if (!state.record || leftRecordedRef.current) return;
    leftRecordedRef.current = true;
    recordLeftSessionRef.current({
      lessonKey: state.lessonKey,
      kind: "practice",
      partNumber: state.partNumber,
      partCount: state.partCount,
      clipsDone: state.clipsDone,
      clipCount: state.clipCount,
      startedAt: new Date(state.startedAt).toISOString(),
    });
    if (state.attemptId) submitPartLeft({ id: state.attemptId, cardsDone: state.clipsDone });
  };
  const noteLeftSessionRef = useRef(noteLeftSession);
  useLayoutEffect(() => {
    noteLeftSessionRef.current = noteLeftSession;
  });

  useEffect(() => {
    let armed = false;
    const timer = window.setTimeout(() => {
      armed = true;
    }, 0);
    const onPageHide = () => noteLeftSessionRef.current();
    window.addEventListener("pagehide", onPageHide, true);
    return () => {
      window.removeEventListener("pagehide", onPageHide, true);
      window.clearTimeout(timer);
      if (armed) noteLeftSessionRef.current();
    };
  }, []);

  const rememberMiss = (card: PracticeCard, attempt?: MissedAttempt | null) => {
    missedClipIdsRef.current.add(card.clip.id);
    const kinds = missedKindsRef.current.get(card.clip.id) ?? new Set<CardKind>();
    kinds.add(statsCardKind(card.kind));
    missedKindsRef.current.set(card.clip.id, kinds);
    if (!attempt) return;
    const answers = missedAnswersRef.current.get(card.clip.id) ?? {};
    if (answers[card.kind]) return;
    missedAnswersRef.current.set(card.clip.id, { ...answers, [card.kind]: attempt });
  };

  /**
   * Counts a first correct answer on this card toward the combo. Returns true when it earns a
   * burst: every 5th in a row, or the last card of a part with no miss at all.
   */
  const countCombo = () => {
    if (!currentCard || !partCards || comboCountedKeyRef.current === currentCard.key) return false;
    comboCountedKeyRef.current = currentCard.key;
    const next = combo + 1;
    setCombo(next);
    const perfect = clipIndex + 1 >= partCards.length && missedCardKeysRef.current.size === 0;
    if (!perfect && next % COMBO_BURST_EVERY !== 0) return false;
    setComboBurst((current) => ({ count: next, perfect, id: (current?.id ?? 0) + 1 }));
    return true;
  };

  const endComboBurst = useCallback(() => setComboBurst(null), []);

  /** Kind-agnostic hearts/streak bookkeeping. Each handler sets its own result state first. */
  const applyResult = (accuracy: number, attempt?: MissedAttempt | null) => {
    if (!currentCard) return;
    if (accuracy === 100) {
      if (countCombo()) playCelebrationSound();
      else playSuccessSound();
      return;
    }

    comboCountedKeyRef.current = null;
    setCombo(0);
    recordWrongAttempt();
    rememberMiss(currentCard, attempt);
    // The first miss of each card costs a heart.
    if (missedCardKeysRef.current.has(currentCard.key)) return;

    missedCardKeysRef.current.add(currentCard.key);
    const nextHearts = heartsLeft - 1;
    setHeartsLeft(Math.max(0, nextHearts));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion) setBreakingIndex(nextHearts);
    playHeartLostSound();
  };

  const handleSubmit = (value: string) => {
    if (!currentClip) return;
    setDraft(value);
    const result = scoreAttempt(value, currentClip.script);
    setScoreResult(result);
    applyResult(result.accuracy, missedAttempt(value, currentClip.script));
  };

  const handleNumberSubmit = (value: string) => {
    if (!currentClip?.answer) return;
    setDraft(value);
    const correct = checkNumberAnswer(value, currentClip.answer);
    const result: ScoreResult = {
      accuracy: correct ? 100 : 0,
      words: [
        {
          word: currentClip.answer,
          status: correct ? "correct" : "incorrect",
          typed: value.trim(),
        },
      ],
    };
    setScoreResult(result);
    applyResult(
      result.accuracy,
      currentClip.answer ? missedAttempt(value, currentClip.answer) : null,
    );
  };

  const handleOrderSubmit = (selected: string[]) => {
    if (!currentClip) return;
    const result = checkOrder(selected, currentClip.script);
    setScoreResult(result);
    applyResult(result.accuracy, missedAttempt(selected.join(" "), currentClip.script));
  };

  const handleMcSubmit = (selectedId: string) => {
    if (!currentCard?.options) return;
    const result = checkMc(selectedId, currentCard.options);
    setMcResult(result);
    const selected = currentCard.options.find((option) => option.id === selectedId);
    const correct = currentCard.options.find((option) => option.correct);
    applyResult(
      result.accuracy,
      selected && correct ? missedAttempt(selected.text, correct.text) : null,
    );
  };

  /** One heart for the first miss on this card. Later wrong pairs only shake. */
  const handlePairingMistake = (entered: string, correct: string) => {
    if (!currentCard) return;
    comboCountedKeyRef.current = null;
    setCombo(0);
    if (missedCardKeysRef.current.has(currentCard.key)) return;

    recordWrongAttempt();
    rememberMiss(currentCard, missedAttempt(entered, correct));
    missedCardKeysRef.current.add(currentCard.key);
    const nextHearts = heartsLeft - 1;
    setHeartsLeft(Math.max(0, nextHearts));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion) setBreakingIndex(nextHearts);
    playHeartLostSound();
  };

  const handlePairingSolved = () => {
    const ids = currentCard?.pairItems?.map((clip) => clip.id) ?? currentCard?.formPairs?.map((pair) => pair.id);
    if (!currentCard || !ids) return;
    if (pairingSolvedKeyRef.current === currentCard.key) return;
    pairingSolvedKeyRef.current = currentCard.key;
    const milestone = countCombo();
    const pairs = ids.map((id) => ({
      viClipId: id,
      deClipId: id,
      correct: true,
    }));
    setPairingResult({
      accuracy: 100,
      correctCount: pairs.length,
      total: pairs.length,
      pairs,
    });
    if (milestone) playCelebrationSound();
    else playSuccessSound();
  };

  const handleTableSubmit = (placed: (string | null)[]) => {
    const rows = currentCard?.tableRows;
    if (!rows) return;
    const result = checkTableFill(rows, placed);
    setTableResult(result);
    const miss = result.blanks.find((blank) => !blank.correct);
    applyResult(result.accuracy, miss ? missedAttempt(miss.placed ?? "", miss.answer) : null);
  };

  const commitPart = () => {
    if (committedRef.current || !partClips || partClips.length === 0) return;
    committedRef.current = true;
    const finishRun = isLastPart;
    // A trail part completes only the clips whose last card it holds; the part itself is saved by key.
    commitLearnListeningPart(
      chapterProgressKey,
      nodeMode && nodePart ? nodePart.completes : partClips.map((clip) => clip.id),
      lessonKey,
      finishRun,
      nodeMode ? nodePart?.key : undefined,
    );
    if (finishRun) pendingRunOrders.delete(chapterProgressKey);
    if (!finishRun) {
      try {
        sessionStorage.setItem(PRACTICE_FOCUS_KEY, chapterProgressKey);
      } catch {
        // Session storage can be blocked. The return URL still asks for focus.
      }
    }
  };

  const openCompleteScreen = (failed = false) => {
    if (
      completingRef.current ||
      !partClips ||
      !partCards ||
      partClips.length === 0 ||
      phase === "complete"
    ) {
      return;
    }
    completingRef.current = true;
    failedRef.current = failed;
    const total = partClips.length;
    const results = clipResultsForCardDeck(
      partCards,
      missedClipIdsRef.current,
      failed,
      clipIndex,
      missedKindsRef.current,
      missedAnswersRef.current,
    );
    const answered = results.length;
    const firstTry = results.filter((clip) => !clip.missed).length;
    const startedAt = partStartedAtRef.current;
    const accuracy = answered === 0 ? 0 : Math.round((firstTry / answered) * 100);
    const elapsedMs = startedAt > 0 ? Date.now() - startedAt : 0;
    const run = buildListeningRunRecord({
      id: partAttemptIdRef.current ?? undefined,
      lessonKey,
      partNumber,
      partCount,
      failed,
      accuracy,
      clipCount: total,
      cardCount: partCards.length,
      elapsedMs,
      clips: partClips,
      missedClipIds: missedClipIdsRef.current,
      clipIndex,
      results,
    });
    if (!run) console.error("Listening run was not saved");
    setSummary({
      questionCount: answered,
      accuracy,
      elapsedMs,
      failed,
      xp: null,
      xpKind: null,
      xpPending: Boolean(run) && !failed,
      quests: null,
      totalXp: null,
    });
    if (!failed) {
      commitPart();
    }
    setPhase("complete");
    if (!run) return;
    void submitListeningRun(run).then((grant) => {
      if (failed) return;
      setSummary((current) =>
        current
          ? {
              ...current,
              xp: grant?.xp ?? null,
              xpKind: grant?.kind ?? null,
              xpPending: false,
              quests: grant?.quests ?? null,
              totalXp: grant?.total ?? null,
            }
          : current,
      );
    });
  };

  const leavePractice = () => {
    setPhase("leaving");
    router.push(pathHref);
  };

  const continueAfterPart = () => {
    const last = nodeRange?.last ?? partCount;
    if (!failedRun && replayPart != null && partNumber < last) {
      const nextPart = partNumber + 1;
      advancePartRef.current = nextPart;
      setPartCards(null);
      setClipIndex(0);
      setScoreResult(null);
      setMcResult(null);
      setPairingResult(null);
      setTableResult(null);
      setDraft("");
      setSummary(null);
      setPhase("practice");
      setReplayPart(nextPart);
      return;
    }
    leavePractice();
  };

  const resetCardResults = () => {
    setAttempt((count) => count + 1);
    setScoreResult(null);
    setMcResult(null);
    setPairingResult(null);
    setTableResult(null);
    setDraft("");
  };

  const handleNext = () => {
    if (!partCards || !currentCard) return;
    if (heartsLeft <= 0) {
      openCompleteScreen(true);
      return;
    }
    if (!isPerfect) {
      setPartCards(requeueMissedClip(partCards, clipIndex));
      resetCardResults();
      return;
    }
    if (clipIndex + 1 >= partCards.length) {
      openCompleteScreen();
      return;
    }
    resetCardResults();
    setClipIndex((index) => index + 1);
  };

  return (
    <div
      data-layout="wide"
      className="relative flex h-dvh w-screen max-w-none flex-col bg-[#fbfbfd] selection:bg-[#0066cc] selection:text-white overflow-hidden"
      style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}
    >
      <div className="pointer-events-none absolute left-1/2 top-0 h-[800px] w-screen -translate-x-1/2 overflow-hidden opacity-50">
        <div className="absolute -top-[20%] -left-[10%] h-[70%] w-[70vw] rounded-full bg-gradient-to-br from-blue-100/40 to-purple-100/40 blur-3xl" />
        <div className="absolute top-[10%] -right-[10%] h-[60%] w-[60vw] rounded-full bg-gradient-to-bl from-teal-100/30 to-blue-50/30 blur-3xl" />
      </div>

      {phase === "practice" ? (
        <header className="z-50 w-full shrink-0 border-b border-black/[0.05] bg-[#fbfbfd]/80 pt-safe shadow-[0_1px_8px_rgba(0,0,0,0.02)] backdrop-blur-xl">
          <div className="mx-auto w-full max-w-4xl px-4 pt-2 pb-3 sm:px-6">
            <motion.p
              className={`mb-1 text-center text-[12px] font-extrabold uppercase tracking-wide ${
                combo >= 2 ? (combo >= 5 ? "text-[#ff9500]" : "text-[#0066cc]") : "invisible"
              }`}
              aria-hidden={combo < 2}
              animate={comboBurst ? { scale: [1, 1.45, 1] } : { scale: 1 }}
              transition={{ duration: 0.5, delay: 0.1, ease: "easeOut" }}
            >
              {Math.max(combo, 2)} liên tiếp
            </motion.p>
            <div className="grid grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3">
              <button
                type="button"
                aria-label="Quay lại"
                onClick={() => {
                  const nothingToLose =
                    clipIndex === 0 &&
                    combo === 0 &&
                    heartsLeft === LISTENING_HEARTS &&
                    !scoreResult &&
                    !mcResult &&
                    !pairingResult &&
                    !tableResult;
                  if (nothingToLose) {
                    noteLeftSession();
                    router.push(pathHref);
                    return;
                  }
                  setQuitOpen(true);
                }}
                className={`flex h-11 w-11 items-center justify-center rounded-full text-[#c7c7cc] transition-colors hover:bg-[#f5f5f7] hover:text-[#aeaeb2] active:scale-95 ${FOCUS_RING}`}
              >
                <span
                  className="material-symbols-outlined translate-y-px text-[22px]"
                  style={{ fontVariationSettings: "'wght' 260" }}
                  aria-hidden="true"
                >
                  close
                </span>
              </button>
              <div
                aria-label="Tiến độ phần này"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progressFill * 100)}
                role="progressbar"
                className="h-[18px] w-full overflow-hidden rounded-full border-b-4 border-[#d5d5d5] bg-[#e8e8e8]"
              >
                <div
                  className={`h-full rounded-full border-b-4 transition-[width,background-color,border-color] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                    combo >= 5
                      ? "border-[#e0a000] bg-gradient-to-b from-[#ffe566] to-[#ffc800]"
                      : "border-[#005bb5] bg-gradient-to-b from-[#7ec4ff] to-[#1a8cff]"
                  }`}
                  style={{ width: `${progressFill * 100}%` }}
                />
              </div>
              {showHearts ? (
                <PartHearts remaining={heartsLeft} total={LISTENING_HEARTS} breakingIndex={breakingIndex} />
              ) : (
                <span className="w-11" aria-hidden="true" />
              )}
            </div>
          </div>
        </header>
      ) : null}

      {/* Not tied to the practice phase, so a PERFEKT! on the last card plays out over the complete screen. */}
      {comboBurst ? (
        <ComboBurst
          key={comboBurst.id}
          count={comboBurst.count}
          perfect={comboBurst.perfect}
          onDone={endComboBurst}
        />
      ) : null}
      <p className="sr-only" aria-live="polite">
        {comboBurst
          ? comboBurst.perfect
            ? "Perfekt! Đúng hết cả phần."
            : `${comboBurst.count} câu đúng liên tiếp!`
          : ""}
      </p>

      {quitOpen && phase === "practice" ? (
        <QuitDialog
          message={
            losesStreakOnQuit
              ? "Bạn sẽ mất tiến độ của phần này và chuỗi ngày."
              : "Bạn sẽ mất tiến độ của phần này nếu dừng bây giờ."
          }
          onStay={() => setQuitOpen(false)}
          onQuit={() => {
            noteLeftSession();
            dropUnfinishedSessionStreak(chapterProgressKey);
            router.push(pathHref);
          }}
        />
      ) : null}

      {!ready || phase === "leaving" ? (
        <SessionContentSkeleton kind="practice" />
      ) : phase === "complete" && summary ? (
        <PartCompleteScreen
          levelPath={course}
          partNumber={nodeRange ? partNumber - nodeRange.first + 1 : partNumber}
          partCount={nodeRange ? nodeRange.last - nodeRange.first + 1 : partCount}
          levelLabel={course.groupLabel}
          chapterLabel={course.lessonLabel}
          questionCount={summary.questionCount}
          accuracy={summary.accuracy}
          elapsedMs={summary.elapsedMs}
          xp={summary.xp}
          xpKind={summary.xpKind}
          xpPending={summary.xpPending}
          totalXp={summary.totalXp}
          questUpdate={summary.quests}
          streakDays={streakDays}
          celebrateStreak={!failedRun}
          finishRun={isLastPart && !failedRun}
          failed={failedRun}
          continueLabel={
            !failedRun && replayPart != null && nodeRange != null && partNumber < nodeRange.last
              ? "Phần tiếp theo"
              : "Về bài học"
          }
          lessonKey={chapterProgressKey}
          finishSide="practice"
          sideFinished={learnChapterCompleted(chapterProgressKey)}
          onContinue={continueAfterPart}
        />
      ) : !currentClip ? (
        <main className="relative flex w-full flex-1 flex-col items-center justify-center px-6 pb-32">
          <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 text-center">
            <h2 className="text-3xl font-bold tracking-tight text-[#1d1d1f]">
              Chưa có bài luyện tập
            </h2>
            <Link
              href={pathHref}
              className={chunkyButton("primary", "w-full")}
            >
              Về bài học
            </Link>
          </div>
        </main>
      ) : (
        <main
          data-dock-inset=""
          className="relative mb-[calc(1.25rem+52px+max(1.5rem,env(safe-area-inset-bottom)))] flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto overscroll-contain"
        >
          <div className="flex w-full max-w-2xl flex-col px-6 pt-4 pb-3 [@media(max-height:760px)]:pt-3">
            {currentCard?.kind === "order" ? (
              <>
                <SentenceOrderCard
                  key={`order-${cardKey}`}
                  translation={currentClip.translationVi}
                  chips={currentCard.bank ?? []}
                  onSubmit={handleOrderSubmit}
                  locked={scoreResult !== null}
                  correct={scoreResult?.accuracy === 100}
                />
              </>
            ) : currentCard?.kind === "listening-order" ? (
              <SentenceOrderCard
                key={`listen-order-${cardKey}`}
                chips={currentCard.bank ?? []}
                onSubmit={handleOrderSubmit}
                locked={scoreResult !== null}
                correct={scoreResult?.accuracy === 100}
                afterPrompt={
                  <div className="mt-4">
                    <AudioPlayerCard
                      key={`listening-order-audio-${cardKey}`}
                      audioPath={currentClip.audioPath}
                    />
                  </div>
                }
              />
            ) : currentCard?.kind === "reply-choice" ? (
              <>
                <AudioPlayerCard
                  key={`reply-choice-audio-${cardKey}`}
                  audioPath={currentClip.audioPath}
                />
                <div className="mt-4">
                  <McCard
                    key={`reply-${cardKey}`}
                    prompt="Was sagst du? · Bạn trả lời thế nào?"
                    options={currentCard.options ?? []}
                    onSubmit={handleMcSubmit}
                    result={mcResult}
                    layout="list"
                    icon="forum"
                  />
                </div>
              </>
            ) : currentCard?.kind === "grammar-gap" ? (
              <McCard
                key={`gap-${cardKey}`}
                speaker
                prompt={currentCard.gap?.prompt ?? currentClip.script}
                eyebrow={currentCard.gap?.labelVi}
                hint={currentClip.translationVi}
                options={currentCard.options ?? []}
                onSubmit={handleMcSubmit}
                result={mcResult}
                icon="edit_note"
              />
            ) : currentCard?.kind === "listening-choice" ? (
              <McCard
                key={`listen-choice-${cardKey}`}
                prompt="Bạn nghe thấy gì?"
                options={currentCard.options ?? []}
                onSubmit={handleMcSubmit}
                result={mcResult}
                icon="hearing"
                afterPrompt={
                  <AudioPlayerCard
                    key={`listening-choice-audio-${cardKey}`}
                    audioPath={currentClip.audioPath}
                  />
                }
              />
            ) : currentCard?.kind === "multiple-choice" || currentCard?.kind === "vi-choice" ? (
              <McCard
                key={`mc-${cardKey}`}
                speaker={currentCard.kind === "multiple-choice"}
                prompt={currentCard.kind === "vi-choice" ? (currentClip.translationVi ?? "") : currentClip.script}
                options={currentCard.options ?? []}
                onSubmit={handleMcSubmit}
                result={mcResult}
              />
            ) : currentCard?.kind === "pairing" ? (
              <PairingCard
                key={`pairing-${cardKey}`}
                items={(currentCard.pairItems ?? []).map((clip) => ({
                  id: clip.id,
                  vi: clip.translationVi ?? "",
                  de: clip.script,
                  ...(clip.imageUrl ? { image: clip.imageUrl } : {}),
                }))}
                onMistake={handlePairingMistake}
                onSolved={handlePairingSolved}
                onNext={handleNext}
                nextLabel="Tiếp theo"
              />
            ) : currentCard?.kind === "conjugation-table" ? (
              <TableFillCard
                key={`conj-table-${cardKey}`}
                verb={currentClip.script}
                translation={currentClip.translationVi}
                tense={currentConjugation?.kind ?? "praesens"}
                tenseLabel={currentConjugation ? lessonConjugationLabel(currentConjugation.kind) : "Präsens"}
                rows={currentCard.tableRows ?? []}
                bank={currentCard.bank ?? []}
                result={tableResult}
                onSubmit={handleTableSubmit}
              />
            ) : currentCard?.kind === "conjugation-pairing" ? (
              <PairingCard
                key={`conj-pairing-${cardKey}`}
                heading={
                  <div className="flex items-center gap-2">
                    <span className="text-[20px] font-semibold tracking-tight text-[#1d1d1f]">{currentClip.script}</span>
                    <span className="rounded-md bg-[#0066cc]/10 px-2 py-0.5 text-[12px] font-bold text-[#0066cc]">
                      {currentConjugation ? lessonConjugationLabel(currentConjugation.kind) : "Präsens"}
                    </span>
                    {currentClip.translationVi ? (
                      <span className="text-[15px] font-medium text-[#86868b] italic">“{currentClip.translationVi}”</span>
                    ) : null}
                  </div>
                }
                matchBy="text"
                items={(currentCard.formPairs ?? []).map((pair) => ({ id: pair.id, vi: pair.person, de: pair.form }))}
                onMistake={handlePairingMistake}
                onSolved={handlePairingSolved}
                onNext={handleNext}
                nextLabel="Tiếp theo"
              />
            ) : currentCard?.kind === "vi-input" ? (
              <>
                <DictationInputCard
                  key={`vi-input-${cardKey}`}
                  prompt={currentClip.translationVi}
                  value={draft}
                  onChange={setDraft}
                  onSubmit={handleSubmit}
                  disabled={scoreResult !== null}
                  showSubmit={scoreResult === null}
                />
              </>
            ) : (
              <>
                <AudioPlayerCard
                  key={cardKey}
                  audioPath={currentClip.audioPath}
                />
                {currentCard?.kind === "number-input" ? (
                  <NumberInputCard
                    key={`number-${cardKey}`}
                    onSubmit={handleNumberSubmit}
                    locked={scoreResult !== null}
                  />
                ) : (
                  <DictationInputCard
                    key={`dictation-${cardKey}`}
                    value={draft}
                    onChange={setDraft}
                    onSubmit={handleSubmit}
                    disabled={scoreResult !== null}
                    showSubmit={scoreResult === null}
                  />
                )}
              </>
            )}

            {mcResult ? (
              <McFeedbackCard
                result={mcResult}
                options={currentCard?.options ?? []}
                clip={currentClip}
                onNext={handleNext}
                nextLabel="Tiếp theo"
                revealSentence={currentCard?.kind === "grammar-gap"}
              />
            ) : null}
            {tableResult && currentCard?.tableRows ? (
              <FeedbackSheet
                tone={tableResult.accuracy === 100 ? "correct" : "wrong"}
                title={tableResult.accuracy === 100 ? praiseFor(currentCard.key) : "Đáp án đúng:"}
                actionLabel="Tiếp theo"
                onAction={handleNext}
              >
                <SheetLine
                  script={currentCard.tableRows.map((row) => `${row.personLabel} ${row.answer}`).join(" · ")}
                  translation={currentClip.translationVi}
                />
              </FeedbackSheet>
            ) : null}
            {scoreResult ? (
              <FeedbackResultCard
                result={scoreResult}
                clip={currentClip}
                onNext={handleNext}
                nextLabel="Tiếp theo"
                skipOnMistake
                speak={currentCard?.kind === "order" || currentCard?.kind === "vi-input"}
              />
            ) : null}
          </div>
        </main>
      )}
    </div>
  );
}
