import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Archivo, IBM_Plex_Mono, Inter } from "next/font/google";
import "./globals.css";

// Self-hosted by Next at build time (same-origin files), so font-src 'self' stays strict.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const archivo = Archivo({ subsets: ["latin"], weight: ["500", "600", "700", "800"], variable: "--font-archivo", display: "swap" });
const plex = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Zan-F Vendor Portal",
  description: "Jobs, requests for quote and bills for Zan-F vendors.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0e1512" };

// Dynamic rendering so Next stamps the per-request CSP nonce (middleware) on its own scripts.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers();
  return (
    <html lang="en-IN" className={inter.variable + " " + archivo.variable + " " + plex.variable}>
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:p-2 focus:text-ink">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
