"use client";

import { Printer } from "lucide-react";

/** Opens the browser's print dialog (where "Save as PDF" is offered). Hidden on paper. */
export function PrintButton({ label, className = "" }: { label: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] border border-line bg-white px-3.5 text-[14px] font-semibold text-brand hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand print:hidden ${className}`}
    >
      <Printer aria-hidden="true" size={18} strokeWidth={1.8} />
      {label}
    </button>
  );
}
