import { DuelHomeScreen } from "@/components/DuelHomeScreen";
import { TrialTeaser } from "@/components/TrialScreens";
import { requireUser } from "@/lib/auth-guard";
import { getDuelHome } from "@/lib/duel-store";
import { getUserClassName, getViewerTrial } from "@/lib/progress-store";

export const dynamic = "force-dynamic";

export default async function DuelPage() {
  const session = await requireUser();
  if ((await getViewerTrial(session.user.id)) && !(await getUserClassName(session.user.id))) {
    return <TrialTeaser feature="duel" />;
  }
  const initial = await getDuelHome({ id: session.user.id, email: session.user.email });
  return <DuelHomeScreen initial={initial} />;
}
