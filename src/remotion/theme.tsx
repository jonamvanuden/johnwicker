import React, { createContext, useContext } from "react";
import type { Theme } from "../lib/manifest/schema";

export const DEFAULT_THEME: Theme = {
  palette: { background: "#0b0b0d", surface: "#17171b", text: "#f2efe9", mutedText: "#9a968e", accent: "#d4a24c", positive: "#7fb069", negative: "#c8553d" },
  typography: { headingFont: "Inter, Arial, sans-serif", bodyFont: "Inter, Arial, sans-serif", headingWeight: 800, uppercaseHeadings: false, letterSpacingEm: 0 },
  safeMarginPct: 6,
  captions: { enabled: false, position: "bottom", fontSize: 42, background: true },
};

const ThemeContext = createContext<Theme>(DEFAULT_THEME);

export function ThemeProvider({ theme, children }: { theme: Theme; children: React.ReactNode }) {
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** Font sizes (at 1080p) per style token; scaled by the composition height. */
export const TOKEN_SIZES: Record<string, number> = {
  chapter: 110,
  headline: 84,
  title: 64,
  statistic: 150,
  quote: 58,
  body: 48,
  caption: 40,
  label: 30,
};
