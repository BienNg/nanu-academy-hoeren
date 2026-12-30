"use server";

import { revalidatePath, updateTag } from "next/cache";
import { auth } from "@/auth";
import {
  ADMIN_DUELS_TAG,
  ADMIN_LISTENING_RUNS_TAG,
  ADMIN_USER_PROGRESS_TAG,
} from "@/lib/admin-list-cache";
import {
  deleteUserAccount,
  isProgressStoreConfigured,
  readPracticeAccuracy,
} from "@/lib/progress-store";
import { TRIAL_CHAPTER_SLUGS, TRIAL_LEVEL_SLUG } from "@/lib/trial";
import { readTotalXp } from "@/lib/xp-store";

export async function deleteOwnAccount(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const userId = (await auth())?.user?.id;
  if (!userId) return { ok: false, error: "Bạn cần đăng nhập lại." };
  if (!isProgressStoreConfigured()) {
    return { ok: false, error: "Không xóa được tài khoản lúc này." };
  }

  try {
    await deleteUserAccount(userId);
  } catch (error) {
    console.error("deleteOwnAccount", error);
    return { ok: false, error: "Không xóa được tài khoản. Thử lại sau một lúc." };
  }

  revalidatePath("/admin", "layout");
  updateTag(ADMIN_USER_PROGRESS_TAG);
  updateTag(ADMIN_DUELS_TAG);
  updateTag(ADMIN_LISTENING_RUNS_TAG);
  return { ok: true };
}

/** XP and accuracy for the trial results screen. Read only when that screen opens. */
export async function readTrialScores(): Promise<{ xp: number | null; accuracy: number | null }> {
  const userId = (await auth())?.user?.id;
  if (!userId) return { xp: null, accuracy: null };
  const [xp, accuracy] = await Promise.all([
    readTotalXp(userId),
    readPracticeAccuracy(
      userId,
      TRIAL_CHAPTER_SLUGS.map((slug) => `${TRIAL_LEVEL_SLUG}/${slug}`),
    ),
  ]);
  return { xp, accuracy };
}
