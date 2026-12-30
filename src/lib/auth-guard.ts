import { notFound, redirect } from "next/navigation";
import type { Session } from "next-auth";
import { cache } from "react";
import { auth } from "@/auth";
import { isAdminUser, type AdminDashboardRole } from "@/lib/admins";
import { classKey } from "@/lib/admin-overview";
import { teacherBase } from "@/lib/teacher-base";
import {
  getUserDashboardFlags,
  getUserInterviewAccess,
  getUserLevelAccess,
  getUserLivingAccess,
  getViewerTrial,
  resolveAccountAccess,
} from "@/lib/progress-store";
import { TRIAL_LEVEL_SLUG, trialOpens } from "@/lib/trial";

/** Allow only same-origin relative paths after Google sign-in. */
export function safeCallbackUrl(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return "/";

  let path = raw;
  try {
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      const url = new URL(raw);
      path = `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    return "/";
  }

  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) {
    return "/";
  }
  if (
    path === "/account" ||
    path.startsWith("/account/") ||
    path.startsWith("/account?")
  ) {
    return "/";
  }
  return path;
}

export async function requireUser() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/account");
  }

  const access = await resolveAccountAccess(
    session.user.id,
    session.user.authAt,
  );
  if (access === "revoked") {
    redirect("/session-ended");
  }

  return session;
}

/**
 * Admins can open every CEFR level. Everyone else needs an explicit grant,
 * and a missing grant sends them back to Home. A running trial opens the A1.1
 * map and its first Lektionen, so a page inside a Lektion must pass its slug.
 */
export async function requireLevelAccess(
  user: { id?: string | null; email?: string | null },
  levelSlug: string,
  chapterSlug?: string,
): Promise<void> {
  if (isAdminUser(user)) return;
  if (!user.id) {
    redirect("/");
  }
  const granted = await getUserLevelAccess(user.id);
  if (granted.includes(levelSlug)) return;
  const trial = await getViewerTrial(user.id);
  if (trialOpens(trial, levelSlug, chapterSlug)) return;
  redirect(trialOpens(trial, levelSlug) ? `/learn/${TRIAL_LEVEL_SLUG}` : "/");
}

/**
 * Admins can open every interview course. Everyone else needs an explicit
 * grant, and a missing grant sends them back to Home.
 */
export async function requireInterviewAccess(user: {
  id?: string | null;
  email?: string | null;
}): Promise<void> {
  if (isAdminUser(user)) return;
  if (!user.id) {
    redirect("/");
  }
  const granted = await getUserInterviewAccess(user.id);
  if (!granted) {
    redirect("/");
  }
}

/**
 * Admins can open every Leben-in-Deutschland workplace. Everyone else needs
 * the `living-<workplace>` grant, and a missing grant sends them back to Home.
 */
export async function requireLivingAccess(
  user: { id?: string | null; email?: string | null },
  workplaceSlug: string,
): Promise<void> {
  if (isAdminUser(user)) return;
  if (!user.id) {
    redirect("/");
  }
  const granted = await getUserLivingAccess(user.id);
  if (!granted.includes(workplaceSlug)) {
    redirect("/");
  }
}

export type DashboardAccess = {
  session: Awaited<ReturnType<typeof requireUser>>;
  role: AdminDashboardRole;
  /** Null for the owner and staff. A teacher's assigned class keys otherwise. */
  teacherClassKeys: ReadonlySet<string> | null;
};

/**
 * Owner, staff, or teacher. Teachers are limited to `teacherClassKeys`.
 * Everyone else gets a 404.
 */
export async function requireDashboard(): Promise<DashboardAccess> {
  const session = await requireUser();
  if (isAdminUser(session.user)) {
    return { session, role: "owner", teacherClassKeys: null };
  }
  const flags = session.user.id
    ? await getUserDashboardFlags(session.user.id)
    : { staff: false, teacher: false, classes: [] };
  if (flags.staff) return { session, role: "staff", teacherClassKeys: null };
  if (flags.teacher) {
    return {
      session,
      role: "teacher",
      teacherClassKeys: new Set(flags.classes.map((name) => classKey(name)).filter((key) => key.length > 0)),
    };
  }
  notFound();
}

/**
 * Full admins and staff. Teachers and everyone else get a 404.
 * Staff can read stats and grant access; delete stays with the full admin.
 */
export async function requireAdmin() {
  const access = await requireDashboard();
  if (access.role === "teacher") notFound();
  return access.session;
}

/**
 * Admins open every trail. A teacher opens every playable node in a course
 * they were granted. The page still checks that grant first.
 */
export async function unlocksLessonPath(user: {
  id?: string | null;
  email?: string | null;
}): Promise<boolean> {
  if (isAdminUser(user)) return true;
  if (!user.id) return false;
  return (await getUserDashboardFlags(user.id)).teacher;
}

export type TeacherSiteAccess =
  | { kind: "signed-out" }
  /** Signed in, but not a teacher, staff member or owner. */
  | { kind: "denied"; email: string | null }
  | {
      kind: "allowed";
      session: Session;
      role: AdminDashboardRole;
      /** Null for the owner and staff: every class. A teacher's assigned class keys otherwise. */
      classKeys: ReadonlySet<string> | null;
    };

/**
 * Who may use the teacher site. Same roles as the dashboard, but a signed-in
 * account without one gets the "chưa có quyền giáo viên" page, not a 404.
 * Cached per request, so the layout and the page share one check.
 */
export const readTeacherSiteAccess = cache(async (): Promise<TeacherSiteAccess> => {
  const session = await auth();
  if (!session?.user?.id) return { kind: "signed-out" };
  const access = await resolveAccountAccess(session.user.id, session.user.authAt);
  if (access === "revoked") return { kind: "signed-out" };
  if (isAdminUser(session.user)) return { kind: "allowed", session, role: "owner", classKeys: null };
  const flags = await getUserDashboardFlags(session.user.id);
  if (flags.staff) return { kind: "allowed", session, role: "staff", classKeys: null };
  if (flags.teacher) {
    return {
      kind: "allowed",
      session,
      role: "teacher",
      classKeys: new Set(flags.classes.map((name) => classKey(name)).filter((key) => key.length > 0)),
    };
  }
  return { kind: "denied", email: session.user.email ?? null };
});

/** Teacher pages: signed-out visitors go to /login, everyone else gets their access. */
export async function requireTeacherSite(): Promise<TeacherSiteAccess & { kind: "allowed" | "denied" }> {
  const access = await readTeacherSiteAccess();
  if (access.kind === "signed-out") redirect(`${await teacherBase()}/login`);
  return access;
}

export function canSeeClass(access: TeacherSiteAccess, key: string): boolean {
  if (access.kind !== "allowed" || !key) return false;
  return access.classKeys === null || access.classKeys.has(key);
}
