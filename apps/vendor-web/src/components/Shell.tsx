"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { client } from "@/lib/api";
import { Loading, useApi } from "@/components/ui";

const TABS = [["/", "Home"], ["/jobs", "Jobs"], ["/rfqs", "RFQs"], ["/bills", "Bills"], ["/more", "More"]] as const;

export interface Me {
  user: { id: string; name: string; email: string };
  vendor: { id: string; name: string };
}

const isActive = (path: string, href: string) =>
  href === "/" ? path === "/" : href === "/more" ? ["/more", "/notifications", "/profile"].some((p) => path.startsWith(p)) : path.startsWith(href);

/** Header, bottom tab bar (mobile first) and the sign-in guard for every page behind it. */
export function Shell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    if (client.getToken()) setSignedIn(true);
    else router.replace("/login");
  }, [router]);
  const { data: me } = useApi<Me>(signedIn ? "/vendor/me" : null);

  if (!signedIn) return <div className="p-4"><Loading /></div>;
  return (
    <div className="min-h-screen pb-20 md:pb-6">
      <header className="on-dark sticky top-0 z-40 bg-carbon text-white shadow-md">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-2">
          <Link href="/" aria-label="Zan-F Vendor Portal, home" className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/zanf-logo-dark.svg" alt="Zan-F Power Systems" width={116} height={40} className="h-10 w-auto" />
          </Link>
          <span className="ml-auto max-w-[55%] truncate text-xs text-white/80" data-testid="header-vendor">{me?.vendor.name}</span>
          <nav aria-label="Main" className="hidden gap-1 md:flex">
            {TABS.map(([href, label]) => (
              <Link key={href} href={href} aria-current={isActive(path, href) ? "page" : undefined} className={"rounded-md px-3 py-2 text-sm font-medium " + (isActive(path, href) ? "bg-white/15" : "text-white/80 hover:bg-white/10")}>
                {label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="gradient-rule" />
      </header>
      <main id="main" className="page-in mx-auto max-w-3xl space-y-4 px-4 py-4">{children}</main>
      <nav aria-label="Main (mobile)" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-steel bg-white md:hidden">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} aria-current={isActive(path, href) ? "page" : undefined} className={"flex min-h-[56px] items-center justify-center text-sm font-semibold " + (isActive(path, href) ? "border-t-2 border-brand text-brand" : "text-slate-600")}>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
