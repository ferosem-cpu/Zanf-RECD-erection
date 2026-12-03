"use client";

import { client } from "./api";

/** Opens an authenticated file in a new tab. The tab is opened before the fetch so popup blockers allow it. */
export async function openFile(id: string): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const url = URL.createObjectURL(await client.blob(`/vendor/files/${encodeURIComponent(id)}/content`));
    if (tab) tab.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

export interface VendorFile {
  id: string;
  fileName: string;
  kind: string;
  mimeType: string;
}
