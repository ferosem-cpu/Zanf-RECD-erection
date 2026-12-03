# vendor-web (vendor.zanf.org)

Zan-F vendor portal: Next.js 15 (App Router), Tailwind 3, React 18. It talks to zan-app-api from the browser with
the same JWT login as the rest of the system. No database, no server secrets. Contract and scope rules:
`docs/VENDOR_PORTAL.md`.

## Local
From the repo root: `npm install`, then `npm run build --workspace=apps/vendor-web` and
`npm run start --workspace=apps/vendor-web` (port 6012). `next dev` is not usable on the Windows build machine.
`npm run test --workspace=apps/vendor-web`. Run a build before `npx tsc --noEmit` (next-env.d.ts refers to .next).

## Vercel project `zan-vendor` (create once; not done by the build)

| Setting | Value |
|---|---|
| Git repository | ferosem-cpu/Zanf-RECD-erection |
| Framework preset | Next.js |
| Root Directory | `.` |
| Install command | `npm install` |
| Build command | `npm run build --workspace=apps/vendor-web` |
| Output directory | `apps/vendor-web/.next` |
| Node.js version | 24.x |
| Production branch | `master` |
| Ignored build step | `git diff --quiet HEAD^ HEAD -- apps/vendor-web packages/shared package.json package-lock.json` |
| Environment (Production and Preview) | `NEXT_PUBLIC_API_URL=https://zan-app-api.vercel.app` |

The root `npm install` builds `packages/shared` (postinstall). No other variables, and never any secret.
Domain: add `vendor.zanf.org` under Settings > Domains and create the CNAME exactly as Vercel shows it.
