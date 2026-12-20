// Everything about timing and colour lives here as data. TOTAL_FRAMES is computed from SCENE, never typed in.
export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const WIDTH_V = 1080;
export const HEIGHT_V = 1920;

export const COLORS = {
  bg: "#001a40",
  bgDeep: "#00112b",
  navy: "#002e6e",
  cyan: "#00baf2",
  cyanSoft: "rgba(0,186,242,0.16)",
  text: "#ffffff",
  textDim: "rgba(255,255,255,0.66)",
  page: "#edf3fa",
  green: "#34c77b",
  greenSoft: "rgba(52,199,123,0.18)",
  amber: "#ffb340",
  red: "#ff5a4f",
  redSoft: "rgba(255,90,79,0.16)",
} as const;

export const FONT = {
  sans: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, monospace",
} as const;

// Scene lengths in frames at 30 fps.
export const SCENE = {
  hook: 150,
  problem: 165,
  trigger: 150,
  ai: 225,
  checklist: 225,
  letter: 210,
  pdf: 195,
  close: 210,
} as const;

export const TOTAL_FRAMES = Object.values(SCENE).reduce((a, b) => a + b, 0);

export const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
