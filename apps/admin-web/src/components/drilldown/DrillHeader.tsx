import * as React from "react";
import Link from "next/link";

export function DrillHeader({ backHref, backLabel, title, summary }: { backHref: string; backLabel: string; title: string; summary?: string }) {
  return (
    <div>
      <Link href={backHref} className="inline-flex min-h-[2.75rem] items-center text-sm font-medium text-gray-500 hover:text-gray-900" data-testid="drill-back">
        &larr; {backLabel}
      </Link>
      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>{title}</h1>
      {summary && <p className="mt-1 text-sm text-gray-500" data-testid="drill-summary">{summary}</p>}
    </div>
  );
}
