"use client";

import Link from "next/link";
import { Empty, ErrorBox, Loading, useApi } from "@/components/ui";
import { client } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { describe, type Notification } from "@/lib/notifications";

export default function NotificationsPage() {
  const { data, error, reload } = useApi<{ items: Notification[]; unreadCount: number }>("/notifications");
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <Loading />;
  const markAll = () => client.api("/notifications/read-all", { method: "POST" }).then(reload, () => {});
  const markOne = (id: string) => void client.api(`/notifications/${id}/read`, { method: "POST" }).catch(() => {});
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl">Notifications</h1>
        {data.unreadCount > 0 && <button className="btn-secondary" onClick={markAll}>Mark all read</button>}
      </div>
      {data.items.length === 0 && <Empty>Nothing yet.</Empty>}
      <ul className="space-y-2">
        {data.items.map((n) => {
          const d = describe(n);
          const body = (
            <>
              <p className={n.readAt ? "" : "font-semibold"}>{n.readAt ? "" : "New: "}{d.text}</p>
              <p className="text-xs text-slate-500">{formatDateTime(n.createdAt)}</p>
            </>
          );
          return (
            <li key={n.id}>
              {d.href ? <Link className="card block text-sm" href={d.href} onClick={() => markOne(n.id)}>{body}</Link> : <div className="card text-sm">{body}</div>}
            </li>
          );
        })}
      </ul>
    </>
  );
}
