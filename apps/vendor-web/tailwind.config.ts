import type { Config } from "tailwindcss";
// Same palette as portal.zanf.org (zan-portal): palette and fonts follow the Zan-F website theme ("Precision Air"): carbon, emission green, flow blue, signal amber.
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: { DEFAULT: "#0d7a45", dark: "#0a6338", light: "#e3f3ea" },
        carbon: { DEFAULT: "#0e1512", 800: "#1c2a24" },
        emission: "#199a56", flow: "#186b9b", signal: "#f5b82e", air: "#f6faf8", steel: "#dee5e1", ink: "#10201a",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        display: ["var(--font-archivo)", "Arial Narrow", "system-ui", "sans-serif"],
        mono: ["var(--font-plex-mono)", "ui-monospace", "monospace"],
      },
      keyframes: { "fade-up": { from: { opacity: "0", transform: "translateY(10px)" }, to: { opacity: "1", transform: "none" } } },
      animation: { "fade-up": "fade-up .4s cubic-bezier(.2,.7,.2,1) both" },
    },
  },
  plugins: [],
} satisfies Config;
