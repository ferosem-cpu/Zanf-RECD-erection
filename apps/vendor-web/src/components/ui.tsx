"use client";

import { useCallback, useEffect, useState } from "react";
import { client } from "@/lib/api";

/** Load a GET endpoint; `reload` refreshes it after a change. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    if (!path) return;
    setLoading(true);
    client
      .api<T>(path)
      .then((d) => { setData(d); setError(null); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [path]);
  useEffect(reload, [reload]);
  return { data, error, loading, reload };
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <div role="status" className="space-y-3 p-2">
      <p className="text-slate-700">{what}…</p>
      <div className="skeleton h-4 w-2/3" />
      <div className="skeleton h-4 w-1/2" />
    </div>
  );
}

export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div role="alert" className="card border-red-300 bg-red-50 text-red-800">
      <p>{message}</p>
      {retry && <button className="btn-secondary mt-3" onClick={retry}>Try again</button>}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="card text-center text-slate-600">{children}</div>;
}

const TONES: Record<string, string> = {
  good: "border-green-700 bg-green-50 text-green-900",
  warn: "border-amber-700 bg-amber-50 text-amber-900",
  bad: "border-red-700 bg-red-50 text-red-800",
  plain: "border-slate-400 bg-slate-100 text-slate-800",
};

/** Always shows the word, never colour alone. */
export function Chip({ tone = "plain", children }: { tone?: "good" | "warn" | "bad" | "plain"; children: React.ReactNode }) {
  return <span className={"chip " + TONES[tone]}>{children}</span>;
}
