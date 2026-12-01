import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";

/** GET one or more API paths; stale responses are dropped when the paths change. */
export function useApiData<T>(paths: string[]): { data: T[] | null; error: string | null } {
  const key = paths.join("|");
  const [state, setState] = useState<{ key: string; data: T[] | null; error: string | null }>({ key: "", data: null, error: null });
  useEffect(() => {
    if (!key) return;
    let live = true;
    Promise.all(key.split("|").map((p) => api<T>(p)))
      .then((data) => live && setState({ key, data, error: null }))
      .catch((e) => live && setState({ key, data: null, error: e instanceof Error ? e.message : "Failed to load" }));
    return () => { live = false; };
  }, [key]);
  return state.key === key ? { data: state.data, error: state.error } : { data: null, error: null };
}
