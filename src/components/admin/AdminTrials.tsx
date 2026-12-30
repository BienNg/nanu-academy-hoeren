"use client";

import { useState, type FormEvent } from "react";
import { changeAdminTrial, grantAdminTrial, removeAdminPendingTrial } from "@/app/admin/actions";
import { Badge, Button, INPUT, Mono, TH, THEAD, TR, TablePanel } from "@/components/admin/AdminUi";
import { formatAdminTimestamp } from "@/lib/admin-overview";
import type { AdminTrialRow } from "@/lib/progress-store";
import {
  TRIAL_CHAPTER_SLUGS,
  TRIAL_DAYS,
  TRIAL_EXTEND_DAYS,
  trialEndLabel,
} from "@/lib/trial";

function TrialStatus({ row }: { row: AdminTrialRow }) {
  if (row.state === "none") return <Badge tone="emerald">Has a course</Badge>;
  if (row.state === "waiting") return <Badge>Not started</Badge>;
  if (row.state === "ended") return <Badge tone="crimson">Ended</Badge>;
  const days = row.daysLeft ?? 0;
  return (
    <Badge tone={days <= 3 ? "amber" : "cobalt"}>
      {days === 0 ? "Last day" : `${days} ${days === 1 ? "day" : "days"} left`}
    </Badge>
  );
}

export function AdminTrials({ rows, disabled }: { rows: AdminTrialRow[] | null; disabled: boolean }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(key: string, write: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    if (busy) return false;
    setBusy(key);
    setError(null);
    try {
      const result = await write();
      if (!result.ok) setError(result.error);
      return result.ok;
    } catch {
      setError("Could not save. Try again.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = email.trim();
    if (!value) return;
    if (await run("new", () => grantAdminTrial(value))) setEmail("");
  }

  const locked = disabled || rows === null;

  return (
    <TablePanel
      icon="hourglass_top"
      title="Free trials"
      hint={`A1.1 Lektion 1 to ${TRIAL_CHAPTER_SLUGS.length} for ${TRIAL_DAYS} days. The days start when the person first opens the app with Google, and access ends by itself.`}
    >
      <form
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-space-12 border-b border-admin-hairline px-space-16 py-space-12 sm:flex-row sm:items-center sm:px-space-20"
      >
        <label className="w-full max-w-md">
          <span className="sr-only">Google email for the trial</span>
          <input
            type="email"
            value={email}
            disabled={locked || busy === "new"}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Google email"
            autoComplete="off"
            className={INPUT}
          />
        </label>
        <Button type="submit" variant="primary" icon="add" disabled={locked || busy !== null || !email.trim()}>
          Give trial
        </Button>
      </form>

      {error || rows === null ? (
        <p role="alert" className="px-space-16 py-space-12 text-admin-body-sm text-admin-crimson-ink sm:px-space-20">
          {error ?? "Trials could not be loaded. Reload the page."}
        </p>
      ) : null}

      {rows && rows.length === 0 ? (
        <p className="px-space-16 py-space-20 text-admin-body-sm text-admin-ink-muted sm:px-space-20">
          No trials yet.
        </p>
      ) : null}

      {rows && rows.length > 0 ? (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full min-w-[52rem] text-left text-admin-body-md">
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Person</th>
                <th className={TH}>Status</th>
                <th className={TH}>Last day</th>
                <th className={TH}>Lessons finished</th>
                <th className={TH}>Last sign-in</th>
                <th className={`${TH} text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const key = row.userId ?? row.email ?? "";
                const { userId, email: rowEmail } = row;
                return (
                  <tr key={key} className={TR}>
                    <td className="px-space-16 py-space-8">
                      {row.name ? <span className="block font-semibold text-admin-ink">{row.name}</span> : null}
                      <Mono className="text-admin-ink-muted">{rowEmail ?? "No email"}</Mono>
                    </td>
                    <td className="px-space-16 py-space-8">
                      <TrialStatus row={row} />
                    </td>
                    <td className="px-space-16 py-space-8 text-admin-ink-muted">
                      {row.endsAt ? trialEndLabel(row.endsAt) : "—"}
                    </td>
                    <td className="px-space-16 py-space-8 text-admin-ink">
                      {row.lessonsDone} of {TRIAL_CHAPTER_SLUGS.length}
                    </td>
                    <td className="px-space-16 py-space-8 text-admin-ink-muted">
                      {formatAdminTimestamp(row.lastSeenAt) ?? "—"}
                    </td>
                    <td className="px-space-16 py-space-8">
                      <div className="flex justify-end gap-space-8">
                        {userId && (row.state === "active" || row.state === "ended") ? (
                          <Button
                            disabled={locked || busy !== null}
                            onClick={() => void run(key, () => changeAdminTrial(userId, "extend"))}
                          >
                            Extend {TRIAL_EXTEND_DAYS} days
                          </Button>
                        ) : null}
                        {userId && (row.state === "active" || row.state === "waiting") ? (
                          <Button
                            variant="ghost"
                            disabled={locked || busy !== null}
                            onClick={() => void run(key, () => changeAdminTrial(userId, "end"))}
                          >
                            End now
                          </Button>
                        ) : null}
                        {!userId && rowEmail ? (
                          <Button
                            variant="ghost"
                            icon="close"
                            disabled={locked || busy !== null}
                            onClick={() => void run(key, () => removeAdminPendingTrial(rowEmail))}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </TablePanel>
  );
}
