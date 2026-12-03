"use client";

import { useEffect, useState } from "react";
import { api, openFileFromApi } from "@/lib/apiClient";

interface JobEvent {
  id: string;
  kind: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: string;
  actor: { id: string; name: string; vendorId: string | null };
}

const words = (s: string | null) => (s ?? "").replaceAll("_", " ");

/** Staff view of what happened on a vendor job. Internal: customers never see these. */
export function VendorJobTimeline({ workOrderId }: { workOrderId: string }) {
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [files, setFiles] = useState<{ id: string; fileName: string; kind: string }[]>([]);

  useEffect(() => {
    api<JobEvent[]>(`/work-orders/${workOrderId}/events`).then(setEvents).catch(() => setEvents([]));
    api<{ id: string; fileName: string; kind: string }[]>(`/work-orders/${workOrderId}/files`).then(setFiles).catch(() => setFiles([]));
  }, [workOrderId]);

  if (events.length === 0 && files.length === 0) return null;
  return (
    <div className="mb-4" data-testid="vendor-job-timeline">
      <p className="text-xs font-semibold text-gray-500 mb-1">Job timeline (internal)</p>
      <ul className="space-y-1 max-h-48 overflow-y-auto">
        {events.map((e) => (
          <li key={e.id} className="text-xs text-gray-700 border-l-2 border-gray-200 pl-2">
            <span className="font-medium">{e.actor.name}</span>
            {e.actor.vendorId ? " (vendor)" : ""}{" "}
            {e.kind === "status" ? `set status to ${words(e.toStatus)}` : e.kind === "photo" ? "added a photo" : "added a note"}
            {e.note ? `: ${e.note}` : ""}
            <span className="text-gray-400"> · {new Date(e.createdAt).toLocaleString("en-IN")}</span>
          </li>
        ))}
      </ul>
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {files.map((f) => (
            <button
              key={f.id}
              type="button"
              className="rounded-lg border border-gray-300 px-2 py-1 text-xs"
              onClick={() => openFileFromApi(`/work-orders/${workOrderId}/files/${f.id}/content`)}
            >
              {f.kind === "status_photo" ? "Status photo" : "Job photo"}: {f.fileName}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
