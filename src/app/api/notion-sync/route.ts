import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { ADMIN_USER_PROGRESS_TAG } from "@/lib/admin-list-cache";
import { CLASS_SCHEDULES_TAG } from "@/lib/class-schedule-store";
import { NOTION_SYNC_TAG, runNotionSync } from "@/lib/notion-sync-store";

export const maxDuration = 120;

/**
 * Vercel Cron calls this once a day at 22:00 UTC (05:00 in Vietnam).
 * Vercel sends CRON_SECRET as a bearer token.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { report, schedulesChanged, accessChanged } = await runNotionSync("cron");
  revalidateTag(NOTION_SYNC_TAG, "max");
  if (schedulesChanged) revalidateTag(CLASS_SCHEDULES_TAG, "max");
  if (accessChanged) revalidateTag(ADMIN_USER_PROGRESS_TAG, "max");
  return NextResponse.json(
    {
      ok: report.ok,
      error: report.error,
      classes: report.classes,
      changed: report.changedClasses.length,
      added: report.added.length,
      removed: report.removed.length,
      warnings: report.warnings.length,
    },
    { status: report.ok ? 200 : 500 },
  );
}
