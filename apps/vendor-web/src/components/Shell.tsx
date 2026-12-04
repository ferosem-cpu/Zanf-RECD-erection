"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { client } from "@/lib/api";
import { Loading, useApi } from "@/components/ui";

// Bottom tab bar on phones (unchanged).
const TABS = [["/", "Home"], ["/jobs", "Jobs"], ["/rfqs", "RFQs"], ["/bills", "Bills"], ["/more", "More"]] as const;

// Side panel, same layout as app.zanf.org: grouped tabs with icons, fixed on desktop,
// a slide-in drawer from the top bar on phones. Colours stay on the Zan-F portal palette.
type Tab = { href: string; label: string; d: string[] };
const I = {
  home: ["M2.25 12l8.954-8.955a1.126 1.126 0 011.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25"],
  jobs: ["M11.42 15.17L17.25 21A2.652 2.652 0 0021 17.25l-5.877-5.877M11.42 15.17l2.496-3.03c.317-.384.74-.626 1.208-.766M11.42 15.17l-4.655 5.653a2.548 2.548 0 11-3.586-3.586l6.837-5.63m5.108-.233c.55-.164 1.164-.188 1.743-.14a4.5 4.5 0 004.486-6.336l-3.276 3.277a3.004 3.004 0 01-2.25-2.25l3.276-3.276a4.5 4.5 0 00-6.336 4.486c.091 1.076-.071 2.264-.904 2.95l-.102.085m-1.745 1.437L5.909 7.5H4.5L1.5 3l1.5-1.5L7.5 4.5v1.409l4.26 4.26m-1.745 1.437l1.745-1.437m6.615 8.206L15.75 15.75M4.867 19.125h.008v.008h-.008v-.008z"],
  rfqs: ["M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h6l6 6v10a2 2 0 01-2 2z"],
  bills: ["M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z"],
  bell: ["M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0"],
  profile: ["M17.982 18.725A7.488 7.488 0 0012 15.75a7.488 7.488 0 00-5.982 2.975m11.963 0a9 9 0 10-11.963 0m11.963 0A8.966 8.966 0 0112 21a8.966 8.966 0 01-5.982-2.275M15 9.75a3 3 0 11-6 0 3 3 0 016 0z"],
  out: ["M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9"],
};
const MAIN: Tab[] = [
  { href: "/", label: "Home", d: I.home },
  { href: "/jobs", label: "Jobs", d: I.jobs },
  { href: "/rfqs", label: "RFQs", d: I.rfqs },
  { href: "/bills", label: "Bills", d: I.bills },
];
const ACCOUNT: Tab[] = [
  { href: "/notifications", label: "Notifications", d: I.bell },
  { href: "/profile", label: "Profile", d: I.profile },
];

export interface Me {
  user: { id: string; name: string; email: string };
  vendor: { id: string; name: string };
}

const isActive = (path: string, href: string) =>
  href === "/" ? path === "/" : href === "/more" ? ["/more", "/notifications", "/profile"].some((p) => path.startsWith(p)) : path.startsWith(href);

function Icon({ d }: { d: string[] }) {
  return (
    <svg aria-hidden className="h-[1.125rem] w-[1.125rem] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      {d.map((p) => <path key={p} strokeLinecap="round" strokeLinejoin="round" d={p} />)}
    </svg>
  );
}

/** Side panel (desktop) / drawer + bottom tab bar (mobile) and the sign-in guard for every page behind it. */
export function Shell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [signedIn, setSignedIn] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (client.getToken()) setSignedIn(true);
    else router.replace("/login");
  }, [router]);
  useEffect(() => setOpen(false), [path]);
  const { data: me } = useApi<Me>(signedIn ? "/vendor/me" : null);

  if (!signedIn) return <div className="p-4"><Loading /></div>;

  const link = (t: Tab) => {
    const active = isActive(path, t.href);
    return (
      <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} data-testid={"nav-" + t.label.toLowerCase()}
        className={"flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 " + (active ? "bg-brand text-white" : "text-white/70 hover:bg-white/10 hover:text-white")}>
        <Icon d={t.d} />{t.label}
      </Link>
    );
  };
  const heading = (s: string) => <p className="px-3 pb-1.5 pt-4 text-[0.625rem] font-semibold uppercase tracking-widest text-white/50">{s}</p>;

  return (
    <div className="flex min-h-screen">
      {open && <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden" onClick={() => setOpen(false)} aria-hidden />}
      <aside id="side-nav" data-testid="sidebar-nav"
        className={"on-dark fixed inset-y-0 left-0 z-50 flex w-60 shrink-0 flex-col overflow-y-auto border-r border-white/10 bg-carbon text-white transition-transform duration-300 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 print:hidden " + (open ? "translate-x-0" : "-translate-x-full")}>
        <div className="flex items-start justify-between gap-2 px-5 pb-3 pt-5">
          <Link href="/" aria-label="Zan-F Vendor Portal, home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/zanf-logo-dark.svg" alt="Zan-F Power Systems" width={116} height={40} className="h-9 w-auto" />
          </Link>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close navigation" className="-mr-1 rounded-md p-1.5 text-white/70 hover:bg-white/10 lg:hidden">
            <svg aria-hidden className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <p className="px-5 pb-2 text-xs font-bold uppercase tracking-widest text-white/50">Vendor Portal</p>
        <div className="gradient-rule" />
        <nav aria-label="Main" className="flex-1 space-y-0.5 px-3">
          {heading("Main")}{MAIN.map(link)}
          {heading("Account")}{ACCOUNT.map(link)}
        </nav>
        <div className="px-3 pb-4 pt-2">
          <div className="mx-1 mb-2 border-t border-white/10" />
          {me && (
            <div className="px-3 py-2 text-xs font-medium text-white/80" data-testid="header-vendor">
              Logged in as<br /><strong className="text-signal">{me.user.name}</strong>
              <div className="text-[10px] opacity-75">{me.vendor.name}</div>
            </div>
          )}
          <button type="button" onClick={() => { client.signOut(); router.replace("/login"); }} className="mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-red-300 transition-colors hover:bg-red-950/40 hover:text-red-200">
            <Icon d={I.out} />Sign out
          </button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col pb-20 lg:pb-0">
        <header className="on-dark sticky top-0 z-30 bg-carbon text-white shadow-md lg:hidden print:hidden">
          <div className="flex h-14 items-center gap-3 px-4">
            <button type="button" onClick={() => setOpen(true)} aria-label="Open navigation" aria-expanded={open} aria-controls="side-nav" className="-ml-1 rounded-lg p-2 text-white/80 hover:bg-white/10">
              <svg aria-hidden className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" /></svg>
            </button>
            <Link href="/" aria-label="Zan-F Vendor Portal, home" className="shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/zanf-logo-dark.svg" alt="Zan-F Power Systems" width={93} height={32} className="h-8 w-auto" />
            </Link>
            <span className="ml-auto max-w-[45%] truncate text-xs text-white/80">{me?.vendor.name}</span>
          </div>
          <div className="gradient-rule" />
        </header>
        <main id="main" className="page-in mx-auto w-full max-w-3xl space-y-4 px-4 py-4 sm:px-6 lg:py-8">{children}</main>
      </div>
      <nav aria-label="Main (mobile)" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-steel bg-white lg:hidden">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} aria-current={isActive(path, href) ? "page" : undefined} className={"flex min-h-[56px] items-center justify-center text-sm font-semibold " + (isActive(path, href) ? "border-t-2 border-brand text-brand" : "text-slate-600")}>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
