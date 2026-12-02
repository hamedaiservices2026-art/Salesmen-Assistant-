import { requireRole } from "@/server/auth/guard";
import { userKeyOf } from "@/server/auth/user-key";
import { BottomNav } from "@/ui/components/BottomNav";
import { OfflineBanner } from "@/ui/components/OfflineBanner";
import { ServiceWorkerSetup } from "@/ui/components/ServiceWorkerSetup";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireRole(["rep", "supervisor"]);
  return (
    <div className="mx-auto flex min-h-dvh max-w-[480px] flex-col bg-white print:max-w-none">
      <ServiceWorkerSetup version={process.env.BUILD_ID ?? "dev"} enabled={process.env.NODE_ENV === "production"} />
      {/* The closes kept on this phone with no signal (plan 4 C2), and their sending. */}
      <OfflineBanner userKey={userKeyOf(ctx)} />
      <div className="flex flex-1 flex-col">{children}</div>
      <BottomNav showTeam={ctx.role === "supervisor"} />
    </div>
  );
}
