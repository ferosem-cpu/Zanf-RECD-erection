import { useEffect, useState } from "react";

/** A query parameter read after mount (no Suspense boundary needed on existing list pages). */
export function useQueryParam(name: string): string | null {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => setValue(new URLSearchParams(window.location.search).get(name)), [name]);
  return value;
}
