"use client";

import Link from "next/link";
import { useAuth } from "@/components/AuthContext";

/** Settings card, Super Admin only: the daily customer WhatsApp summaries waiting for approval. */
export default function WhatsappDigestsLink() {
  const { user, hasPermission } = useAuth();
  if (user?.role.key !== "super_admin" || !hasPermission("manage_settings")) return null;
  return (
    <section className="card p-4 sm:p-6">
      <h2 className="text-base sm:text-lg font-semibold mb-1">Customer WhatsApp summaries</h2>
      <p className="text-sm text-gray-500 mb-4">
        Each day&apos;s site updates for customers wait here for your approval before anything is sent.
      </p>
      <Link href="/settings/whatsapp-digests" className="btn-primary inline-block px-4 py-2 text-sm">
        Review summaries
      </Link>
    </section>
  );
}
