"use client";

import { useRouter } from "next/navigation";
import type { Me } from "@/components/Shell";
import { ErrorBox, Loading, useApi } from "@/components/ui";
import { client } from "@/lib/api";

export default function ProfilePage() {
  const router = useRouter();
  const { data, error, reload } = useApi<Me>("/vendor/me");
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <h1 className="text-2xl">Profile</h1>
      <section className="card space-y-1">
        <p className="font-semibold">{data.user.name}</p>
        <p className="text-sm text-slate-600">{data.user.email}</p>
        <p className="text-sm">{data.vendor.name}</p>
      </section>
      <p className="text-sm text-slate-600">To change your name or e-mail, ask your Zan-F contact.</p>
      <button className="btn-secondary w-full" onClick={() => { client.signOut(); router.replace("/login"); }}>Sign out</button>
    </>
  );
}
