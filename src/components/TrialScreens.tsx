"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { BottomNav } from "@/components/BottomNav";
import { ChunkyButton, chunkyButton } from "@/components/chunkyButton";
import {
  FightingPingu,
  LevelDonePingu,
  ReadingPingu,
  WavingPingu,
} from "@/components/session/Pingu";
import {
  TRIAL_CHAPTER_SLUGS,
  TRIAL_CONTACT,
  trialDaysLabel,
  trialEndLabel,
  type TrialScreen,
  type TrialView,
} from "@/lib/trial";

const TILE = "rounded-2xl border-2 border-b-4 border-[#e5e5ea] bg-white";
const LESSON_COUNT = TRIAL_CHAPTER_SLUGS.length;

const COURSE_ADDS: readonly { icon: string; text: string }[] = [
  { icon: "videocam", text: "Học trực tiếp với giáo viên" },
  { icon: "school", text: "Giáo viên có chuyên môn" },
  { icon: "support_agent", text: "Hỗ trợ 1-1 24/7" },
  { icon: "lock_open", text: "Tất cả Lektion của khóa học" },
];

/** Null while loading, or when it could not be read. The tile then shows a dash. */
export type TrialResults = {
  words: number;
  xp: number | null;
  accuracy: number | null;
};

function Icon({ name, className }: { name: string; className: string }) {
  return (
    <span
      className={`material-symbols-outlined shrink-0 ${className}`}
      style={{ fontVariationSettings: "'FILL' 1" }}
      aria-hidden="true"
    >
      {name}
    </span>
  );
}

function ContactButtons({ messengerLabel = "Nhắn Messenger để đăng ký" }: { messengerLabel?: string }) {
  return (
    <div className="flex w-full flex-col gap-3">
      <a
        href={TRIAL_CONTACT.messenger}
        target="_blank"
        rel="noopener noreferrer"
        className={chunkyButton("primary", "w-full text-center tracking-normal")}
      >
        {messengerLabel}
      </a>
      <a
        href={TRIAL_CONTACT.zalo}
        target="_blank"
        rel="noopener noreferrer"
        className={chunkyButton("secondary", "w-full text-center tracking-normal")}
      >
        Nhắn Zalo
      </a>
    </div>
  );
}

function CourseAdds() {
  return (
    <ul className="flex flex-col gap-3">
      {COURSE_ADDS.map((entry) => (
        <li key={entry.text} className="flex items-center gap-3 text-left">
          <Icon name={entry.icon} className="text-[22px] text-[#0066cc]" />
          <span className="text-[15px] leading-5 font-bold text-[#1d1d1f]">{entry.text}</span>
        </li>
      ))}
    </ul>
  );
}

function WelcomeRow({ icon, title, detail }: { icon: string; title: string; detail: string }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3 text-left">
      <Icon name={icon} className="text-[26px] text-[#0066cc]" />
      <span className="min-w-0">
        <span className="block text-[15px] leading-5 font-extrabold text-[#1d1d1f]">{title}</span>
        <span className="block text-[13px] leading-5 font-semibold text-[#6e6e73]">{detail}</span>
      </span>
    </li>
  );
}

function ResultTile({ label, value }: { label: string; value: string }) {
  return (
    <div className={`${TILE} flex min-w-0 flex-col items-center justify-center px-2 py-3 text-center`}>
      <dd className="order-1 text-[22px] leading-7 font-extrabold text-[#0066cc]">{value}</dd>
      <dt className="order-2 text-[12px] leading-4 font-bold text-[#6e6e73]">{label}</dt>
    </div>
  );
}

/** Welcome, congrats and "trial ended", each a full screen over the map. */
export function TrialOverlay({
  screen,
  trial,
  lessonsDone,
  results,
  onClose,
}: {
  screen: TrialScreen;
  trial: Pick<TrialView, "endsAt" | "daysLeft">;
  lessonsDone: number;
  results: TrialResults;
  onClose: () => void;
}) {
  const reduceMotion = useReducedMotion() === true;
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);

  // The map behind stays still, and a screen reader starts at the title.
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    titleRef.current?.focus({ preventScroll: true });
    return () => {
      root.style.overflow = previous;
    };
  }, []);

  const copy: { mascot: ReactNode; title: string; body: string } =
    screen === "welcome"
      ? {
          mascot: <WavingPingu className="w-[150px]" />,
          title: "Chào mừng bạn đến với NaNu Go!",
          body: `Bạn được học thử miễn phí ${LESSON_COUNT} bài đầu tiên.`,
        }
      : screen === "congrats"
        ? {
            mascot: <LevelDonePingu className="h-[180px]" />,
            title: `Bạn đã hoàn thành ${LESSON_COUNT} bài học thử!`,
            body: "Đây là kết quả của bạn cho đến hôm nay.",
          }
        : {
            mascot: <ReadingPingu size={140} />,
            title: "Thời gian học thử đã kết thúc",
            body: "Tiến độ của bạn vẫn được lưu. Đăng ký khóa học để học tiếp từ chỗ bạn dừng lại.",
          };

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[90] overflow-x-hidden overflow-y-auto overscroll-contain bg-[#fbfbfd] pt-safe pb-safe"
      style={{ fontFamily: "var(--font-plus-jakarta-sans), 'Plus Jakarta Sans', sans-serif" }}
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.2 }}
    >
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col px-6 py-6">
        <div className="flex flex-1 flex-col items-center justify-center gap-5">
          <div className="flex justify-center" aria-hidden="true">
            {copy.mascot}
          </div>
          <div className="text-center">
            <h2
              id={titleId}
              ref={titleRef}
              tabIndex={-1}
              className="text-[26px] leading-8 font-extrabold tracking-tight text-balance text-[#1d1d1f] outline-none"
            >
              {copy.title}
            </h2>
            <p className="mt-2 text-[16px] leading-6 font-semibold text-pretty text-[#6e6e73]">{copy.body}</p>
          </div>

          {screen === "welcome" ? (
            <ul className={`${TILE} w-full divide-y-2 divide-[#e5e5ea]`}>
              <WelcomeRow
                icon="menu_book"
                title="Lektion 1, 2 và 3 của A1.1"
                detail="Video, từ vựng và luyện tập"
              />
              <WelcomeRow
                icon="event"
                title={`Học đến hết ngày ${trialEndLabel(trial.endsAt)}`}
                detail={trialDaysLabel(trial.daysLeft)}
              />
              <WelcomeRow
                icon="flag"
                title={`Mục tiêu: hoàn thành cả ${LESSON_COUNT} bài`}
                detail="Học lần lượt, bài trước mở bài sau"
              />
            </ul>
          ) : (
            <>
              <dl className="grid w-full grid-cols-3 gap-2">
                {screen === "ended" ? (
                  <ResultTile label="Bài đã xong" value={`${lessonsDone}/${LESSON_COUNT}`} />
                ) : (
                  <ResultTile label="Trả lời đúng" value={results.accuracy == null ? "–" : `${results.accuracy}%`} />
                )}
                <ResultTile label="Từ và câu" value={String(results.words)} />
                <ResultTile label="Tổng XP" value={results.xp == null ? "–" : String(results.xp)} />
              </dl>
              <section className={`${TILE} w-full p-4`}>
                <h3 className="mb-3 text-left text-[15px] font-extrabold text-[#1d1d1f]">
                  Khi đăng ký khóa học, bạn có thêm
                </h3>
                <CourseAdds />
              </section>
            </>
          )}
        </div>

        <div className="mt-6 flex flex-col gap-3">
          {screen === "welcome" ? (
            <ChunkyButton variant="success" className="w-full" onClick={onClose}>
              Bắt đầu học thử
            </ChunkyButton>
          ) : (
            <>
              <ContactButtons />
              <button
                type="button"
                onClick={onClose}
                className="h-11 rounded-2xl text-[15px] font-extrabold text-[#6e6e73] outline-none hover:text-[#1d1d1f] focus-visible:ring-2 focus-visible:ring-[#0066cc]"
              >
                {screen === "congrats" ? "Tiếp tục luyện tập" : "Xem lộ trình"}
              </button>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}

/** Top of the map: days left and finished lessons, or how to go on after the end. */
export function TrialStatusCard({
  trial,
  lessonsDone,
}: {
  trial: Pick<TrialView, "status" | "endsAt" | "daysLeft">;
  lessonsDone: number;
}) {
  if (trial.status === "ended") {
    return (
      <section className={`${TILE} flex flex-col gap-3 p-4`}>
        <div>
          <h2 className="text-[17px] leading-6 font-extrabold text-[#1d1d1f]">Học thử đã kết thúc</h2>
          <p className="text-[14px] leading-5 font-semibold text-[#6e6e73]">
            Tiến độ của bạn vẫn được lưu. Đăng ký khóa học để học tiếp.
          </p>
        </div>
        <ContactButtons />
      </section>
    );
  }
  const urgent = trial.daysLeft <= 3;
  return (
    <section className={`${TILE} p-4`} aria-label="Học thử miễn phí">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] leading-5 font-extrabold text-[#1d1d1f]">Học thử miễn phí</h2>
        <span
          className={`flex shrink-0 items-center gap-1 text-[14px] font-extrabold ${
            urgent ? "text-[#c2410c]" : "text-[#0066cc]"
          }`}
        >
          <Icon name="schedule" className="text-[18px]" />
          {trialDaysLabel(trial.daysLeft)}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-1.5" aria-hidden="true">
        {TRIAL_CHAPTER_SLUGS.map((slug, index) => (
          <span
            key={slug}
            className={`h-2.5 rounded-full ${index < lessonsDone ? "bg-[#34C759]" : "bg-[#e5e5ea]"}`}
          />
        ))}
      </div>
      <p className="mt-2 text-[13px] leading-5 font-semibold text-[#6e6e73]">
        Đã xong {lessonsDone}/{LESSON_COUNT} bài. Học đến hết ngày {trialEndLabel(trial.endsAt)}.
      </p>
    </section>
  );
}

/** On the path, right after the last trial Lektion. */
export function TrialSignUpCard({ lessonsDone }: { lessonsDone: number }) {
  return (
    <section className={`${TILE} flex w-full flex-col gap-4 p-4`}>
      <div>
        <h2 className="text-[19px] leading-6 font-extrabold text-[#1d1d1f]">
          {lessonsDone >= LESSON_COUNT ? `Bạn đã xong ${LESSON_COUNT} bài học thử!` : "Học thử đến đây"}
        </h2>
        <p className="mt-1 text-[14px] leading-5 font-semibold text-[#6e6e73]">
          Các bài tiếp theo có trong khóa học. Khi đăng ký, bạn có thêm:
        </p>
      </div>
      <CourseAdds />
      <ContactButtons />
    </section>
  );
}

/** Stands in for the duel and ranking tabs, which need a class. */
export function TrialTeaser({ feature }: { feature: "duel" | "ranking" }) {
  const duel = feature === "duel";
  return (
    <>
      <main
        className="flex min-h-dvh w-full flex-1 flex-col items-center justify-center bg-[#fbfbfd] px-6 pt-[calc(env(safe-area-inset-top,0px)+2rem)] pb-[calc(7.5rem+env(safe-area-inset-bottom,0px))]"
        style={{ fontFamily: "var(--font-plus-jakarta-sans), 'Plus Jakarta Sans', sans-serif" }}
      >
        <div className="flex w-full max-w-md flex-col items-center gap-5 text-center">
          <div aria-hidden="true">
            {duel ? <FightingPingu size={150} /> : <LevelDonePingu className="h-[180px]" />}
          </div>
          <div>
            <h1 className="text-[26px] leading-8 font-extrabold tracking-tight text-balance text-[#1d1d1f]">
              {duel ? "Đấu với bạn cùng lớp" : "Xếp hạng cùng lớp"}
            </h1>
            <p className="mt-2 text-[16px] leading-6 font-semibold text-pretty text-[#6e6e73]">
              {duel
                ? "Thách đấu từ vựng với các bạn trong lớp. Tính năng này có trong khóa học."
                : "So XP mỗi tuần với các bạn trong lớp. Tính năng này có trong khóa học."}
            </p>
          </div>
          <ContactButtons messengerLabel="Nhắn Messenger để hỏi" />
        </div>
      </main>
      <BottomNav />
    </>
  );
}
