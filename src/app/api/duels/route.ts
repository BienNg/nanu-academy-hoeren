import { NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  countUnclaimedResults,
  createDuel,
  getDuelHome,
  listUnstartedChallenges,
  logDuelMatchFailure,
} from "@/lib/duel-store";
import { isAdminUser } from "@/lib/admins";
import {
  getUserClassName,
  getViewerTrial,
  isProgressStoreConfigured,
  resolveAccountAccess,
} from "@/lib/progress-store";
import { emptyDuelHome } from "@/lib/duels";

function revokedResponse() {
  return NextResponse.json({ error: "Account deleted", revoked: true }, { status: 410 });
}

async function viewer() {
  const session = await auth();
  if (!session?.user?.id) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (!isProgressStoreConfigured()) {
    return { response: NextResponse.json(emptyDuelHome(false), { status: 200 }) };
  }
  const access = await resolveAccountAccess(session.user.id, session.user.authAt);
  if (access === "revoked") return { response: revokedResponse() };
  return { user: session.user };
}

export async function GET(request: Request) {
  const gate = await viewer();
  if ("response" in gate && gate.response) return gate.response;
  if (!("user" in gate) || !gate.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (new URL(request.url).searchParams.get("badge") === "1") {
    const [challenges, className, claims, trial] = await Promise.all([
      listUnstartedChallenges(gate.user.id),
      getUserClassName(gate.user.id),
      countUnclaimedResults(gate.user.id),
      getViewerTrial(gate.user.id),
    ]);
    // Duels need classmates. Open challenges still show the tab so they can be played.
    // A trial learner sees it too: the page tells them what the course adds.
    const available =
      isAdminUser(gate.user) || Boolean(className) || trial !== null || challenges.length > 0 || claims > 0;
    return NextResponse.json({
      count: challenges.length + claims,
      challenges,
      claims,
      available,
    });
  }
  const home = await getDuelHome({ id: gate.user.id, email: gate.user.email });
  return NextResponse.json(home);
}

export async function POST() {
  const gate = await viewer();
  if ("response" in gate && gate.response) {
    if (!isProgressStoreConfigured()) {
      const session = await auth();
      if (session?.user?.id) {
        await logDuelMatchFailure(session.user.id, "Progress store is not configured.");
      }
      return NextResponse.json({ ok: false, block: "unavailable" }, { status: 503 });
    }
    return gate.response;
  }
  if (!("user" in gate) || !gate.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const created = await createDuel({ id: gate.user.id, email: gate.user.email });
  return NextResponse.json(created);
}
