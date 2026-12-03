import "./_testEnv";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Router } from "express";
import { PERMISSION_KEY } from "@recd/shared";
import { prisma } from "../src/lib/prisma";
import { signToken } from "../src/lib/jwt";

// Shared fake-Prisma + HTTP harness for the vendor isolation matrix: the real router and the real
// authenticate middleware run against fake delegates, never a database.

export function replace(t: any, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(prisma, key);
  Object.defineProperty(prisma, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(prisma, key, original);
    else Reflect.deleteProperty(prisma, key);
  });
}

const ENGINEER_PERMS = [
  PERMISSION_KEY.VIEW_SITE_STATUS,
  PERMISSION_KEY.CHANGE_SITE_STATUS,
  PERMISSION_KEY.ACT_ASSIGNED_COMPLAINTS,
  PERMISSION_KEY.ACT_ASSIGNED_WORK_ORDERS,
  PERMISSION_KEY.RECORD_VENDOR_INVOICE,
  PERMISSION_KEY.USE_VENDOR_PORTAL,
] as string[];

interface Actor {
  roleKey: string;
  permissions: string[];
  vendorId: string | null;
  customerId: string | null;
  vendorStatus?: string;
}

export const ACTORS: Record<"staff" | "staffNoKeys" | "vendorA" | "vendorB" | "vendorArchived" | "internalEngineer" | "customer", Actor> = {
  staffNoKeys: { roleKey: "sales", permissions: [PERMISSION_KEY.VIEW_SITE_STATUS], vendorId: null, customerId: null },
  vendorArchived: { roleKey: "erection_engineer", permissions: ENGINEER_PERMS, vendorId: "vA", customerId: null, vendorStatus: "archived" },
  internalEngineer: { roleKey: "erection_engineer", permissions: ENGINEER_PERMS, vendorId: null, customerId: null },
  staff: { roleKey: "owner_admin", permissions: Object.values(PERMISSION_KEY) as string[], vendorId: null, customerId: null },
  vendorA: { roleKey: "erection_engineer", permissions: ENGINEER_PERMS, vendorId: "vA", customerId: null },
  vendorB: { roleKey: "erection_engineer", permissions: ENGINEER_PERMS, vendorId: "vB", customerId: null },
  customer: { roleKey: "customer", permissions: [PERMISSION_KEY.VIEW_SITE_STATUS, PERMISSION_KEY.RAISE_COMPLAINT], vendorId: null, customerId: "c1" },
};
export type ActorName = keyof typeof ACTORS | "anon";
export const ALL_ACTORS: ActorName[] = ["staff", "vendorA", "vendorB", "customer", "anon"];

/** Fake `user.findUnique` for the authenticate middleware: the token's userId is the actor name. */
export function fakeUsers(t: any, extra: Record<string, unknown> = {}) {
  replace(t, "user", {
    ...extra,
    findUnique: async ({ where }: any) => {
      const a = ACTORS[where.id as keyof typeof ACTORS];
      if (!a) return null;
      return {
        id: where.id, isActive: true, vendorId: a.vendorId, customerId: a.customerId,
        vendor: a.vendorId ? { status: a.vendorStatus ?? "approved" } : null,
        role: { key: a.roleKey, permissions: a.permissions.map((key) => ({ permission: { key } })) },
      };
    },
  });
}

export async function serveRouter(t: any, mount: string, router: Router) {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(mount, router);
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (actor: ActorName, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (actor !== "anon") headers.Authorization = `Bearer ${signToken({ userId: actor, roleKey: ACTORS[actor].roleKey })}`;
    // A Buffer is sent as the raw file body of an upload.
    const raw = Buffer.isBuffer(body);
    if (raw) headers["Content-Type"] = "application/octet-stream";
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* binary or empty */ }
    return { status: res.status, body: json, text };
  };
}
