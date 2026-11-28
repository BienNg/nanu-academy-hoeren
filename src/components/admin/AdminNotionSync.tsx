"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { runAdminNotionSync } from "@/app/admin/actions";
import { MaterialIcon } from "@/components/admin/AdminShell";
import { Badge, Button, CARD, IconTile, formatCount, type BadgeTone } from "@/components/admin/AdminUi";
import { ADMIN_COLORS } from "@/lib/admin-tokens";
import type { NotionSyncReport } from "@/lib/notion-sync-store";

const LABEL = "text-admin-label-sm uppercase text-admin-ink-subtle";

type ListKey = "warnings" | "removed" | "added" | "moved" | "teachers" | "unmatched";

const TIME = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatRunTime(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "unknown" : `${TIME.format(date)} (Vietnam)`;
}

export function AdminNotionSync({
  report: initialReport,
  configured,
  levelLabel,
}: {
  report: NotionSyncReport | null;
  /** NOTION_TOKEN is set on the server. */
  configured: boolean;
  levelLabel: (slug: string) => string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [report, setReport] = useState(initialReport);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ListKey | null>(null);

  async function sync() {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    try {
      const result = await runAdminNotionSync();
      if (result.report) setReport(result.report);
      if (!result.ok) setError(result.error);
      startTransition(() => router.refresh());
    } catch {
      setError("The sync did not finish. Try again.");
    } finally {
      setSyncing(false);
    }
  }

  const lists: { key: ListKey; label: string; count: number; tone: BadgeTone }[] = report?.ok
    ? [
        { key: "warnings", label: "Warnings", count: report.warnings.length, tone: "amber" },
        { key: "removed", label: "Access removed", count: report.removed.length, tone: "crimson" },
        { key: "added", label: "Levels added", count: report.added.length, tone: "emerald" },
        { key: "moved", label: "Class changed", count: report.moved.length, tone: "cobalt" },
        { key: "teachers", label: "Teacher access", count: report.teachers.length, tone: "cobalt" },
        { key: "unmatched", label: "Paid, not signed up", count: report.unmatched.length, tone: "neutral" },
      ]
    : [];
  const failed = error ?? (report && !report.ok ? report.error : null);

  return (
    <section aria-label="Notion sync" className={`${CARD} flex flex-col`}>
      <div className="flex flex-wrap items-center gap-space-12 px-space-16 py-space-12 sm:px-space-20">
        <div className="flex min-w-0 flex-1 items-center gap-space-8">
          <IconTile icon="sync" color={ADMIN_COLORS.cobalt} />
          <div className="min-w-0">
            <h3 className={LABEL}>Notion sync</h3>
            <p className="text-admin-body-sm text-admin-ink-muted">
              Last run {formatRunTime(report?.at ?? null)}
              {report?.ok === false && report.lastSuccessAt ? ` · last success ${formatRunTime(report.lastSuccessAt)}` : ""}
              {" · "}daily at 05:00
            </p>
          </div>
        </div>
        {report ? (
          <Badge tone={report.ok ? "emerald" : "crimson"} dot>
            {report.ok ? `${formatCount(report.classes)} classes` : "Failed"}
          </Badge>
        ) : null}
        <Button variant="primary" icon="sync" onClick={() => void sync()} disabled={syncing || !configured}>
          {syncing ? "Syncing…" : "Sync from Notion"}
        </Button>
      </div>

      {!configured ? (
        <p className="border-t border-admin-hairline px-space-16 py-space-12 text-admin-body-sm text-admin-ink-subtle sm:px-space-20">
          Set NOTION_TOKEN on the server to turn the sync on.
        </p>
      ) : null}

      {failed ? (
        <p className="border-t border-admin-crimson-border bg-admin-crimson-wash px-space-16 py-space-12 text-admin-body-sm text-admin-crimson-ink sm:px-space-20">
          {failed}
        </p>
      ) : null}

      {report?.ok ? (
        <div className="flex flex-col gap-space-12 border-t border-admin-hairline px-space-16 py-space-12 sm:px-space-20">
          <p className="text-admin-body-sm text-admin-ink-muted">
            {formatCount(report.pages)} Notion pages · {formatCount(report.changedClasses.length)}{" "}
            {report.changedClasses.length === 1 ? "schedule" : "schedules"} changed
            {report.changedClasses.length > 0 ? ` (${report.changedClasses.slice(0, 12).join(", ")}${report.changedClasses.length > 12 ? " …" : ""})` : ""}
          </p>
          <div className="flex flex-wrap gap-space-8">
            {lists.map((list) => (
              <button
                key={list.key}
                type="button"
                aria-expanded={open === list.key}
                disabled={list.count === 0}
                onClick={() => setOpen((current) => (current === list.key ? null : list.key))}
                className="inline-flex items-center gap-space-4 rounded-admin-control outline-none focus-visible:shadow-admin-focus disabled:opacity-50"
              >
                <Badge tone={list.count > 0 ? list.tone : "neutral"}>
                  {list.label} · {formatCount(list.count)}
                </Badge>
                {list.count > 0 ? (
                  <MaterialIcon name={open === list.key ? "expand_less" : "expand_more"} className="text-[16px] text-admin-ink-subtle" />
                ) : null}
              </button>
            ))}
          </div>
          {open ? <SyncList report={report} list={open} levelLabel={levelLabel} /> : null}
        </div>
      ) : null}
    </section>
  );
}

function SyncList({
  report,
  list,
  levelLabel,
}: {
  report: NotionSyncReport;
  list: ListKey;
  levelLabel: (slug: string) => string;
}) {
  const person = (name: string, email: string) => (
    <>
      <span className="font-semibold text-admin-ink">{name || email}</span>
      {name ? <span className="text-admin-ink-subtle"> · {email}</span> : null}
    </>
  );
  const items: { key: string; body: ReactNode }[] =
    list === "warnings"
      ? report.warnings.map((warning, index) => ({ key: `${index}`, body: warning.message }))
      : list === "removed" || list === "added"
        ? report[list].map((line, index) => ({
            key: `${index}`,
            body: (
              <>
                {person(line.name, line.email)}
                <span className="text-admin-ink-muted">
                  {" "}
                  · {line.code} {levelLabel(line.level)}
                  {line.signedUp ? "" : " · not signed up yet"}
                </span>
              </>
            ),
          }))
        : list === "moved"
          ? report.moved.map((line, index) => ({
              key: `${index}`,
              body: (
                <>
                  {person(line.name, line.email)}
                  <span className="text-admin-ink-muted">
                    {" "}
                    · {line.from ?? "no class"} → {line.to ?? "no class"}
                  </span>
                </>
              ),
            }))
          : list === "teachers"
            ? report.teachers.map((line, index) => ({
                key: `${index}`,
                body: (
                  <>
                    {person(line.name, line.email)}
                    <span className="text-admin-ink-muted">
                      {" "}
                      · {line.codes.join(", ")}
                      {line.signedUp ? "" : " · on first sign-in"}
                    </span>
                  </>
                ),
              }))
            : report.unmatched.map((line, index) => ({
                key: `${index}`,
                body: (
                  <>
                    {person(line.name, line.email)}
                    <span className="text-admin-ink-muted"> · {line.code}</span>
                  </>
                ),
              }));

  return (
    <ul className="flex max-h-80 flex-col divide-y divide-admin-hairline overflow-y-auto rounded-admin-control border border-admin-hairline">
      {items.map((item) => (
        <li key={item.key} className="px-space-12 py-space-8 text-admin-body-sm text-admin-ink">
          {item.body}
        </li>
      ))}
    </ul>
  );
}
