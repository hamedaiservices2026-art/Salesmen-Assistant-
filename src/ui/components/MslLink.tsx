import Link from "next/link";
import { ListChecks } from "lucide-react";

/** The home screen's way into MSL / TDP coaching (/app/msl). */
export function MslLink({ label }: { label: string }) {
  return (
    <Link
      href="/app/msl"
      className="flex min-h-[52px] items-center justify-center gap-2.5 rounded-xl border border-line bg-white text-base font-bold text-ink no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      <ListChecks aria-hidden="true" size={22} strokeWidth={1.8} />
      {label}
    </Link>
  );
}
