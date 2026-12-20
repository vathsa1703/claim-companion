import React, { useContext } from "react";
import { AbsoluteFill, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { VerticalLayoutContext } from "./vertical-context";
import { CLAMP, COLORS, FONT } from "./tokens";

export const useVertical = () => useContext(VerticalLayoutContext);

/** Fades and rises in over 14 frames from `at`, and (optionally) out over 10 frames from `out`. */
export function useReveal(at: number, out?: number, rise = 28) {
  const frame = useCurrentFrame();
  const inP = interpolate(frame, [at, at + 14], [0, 1], CLAMP);
  const outP = out === undefined ? 0 : interpolate(frame, [out, out + 10], [0, 1], CLAMP);
  return { opacity: inP * (1 - outP), transform: `translateY(${(1 - inP) * rise - outP * 10}px)` } as React.CSSProperties;
}

/** Words that rise in one after another. */
export const Words: React.FC<{
  text: string; at: number; size: number; color?: string; weight?: number; out?: number; align?: "left" | "center"; stagger?: number;
}> = ({ text, at, size, color = COLORS.text, weight = 800, out, align = "left", stagger = 3 }) => {
  const frame = useCurrentFrame();
  const outP = out === undefined ? 0 : interpolate(frame, [out, out + 10], [0, 1], CLAMP);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: `0 ${size * 0.26}px`, justifyContent: align === "center" ? "center" : "flex-start", opacity: 1 - outP }}>
      {text.split(" ").map((w, i) => {
        const f = at + i * stagger;
        return (
          <span key={i} style={{
            fontFamily: FONT.sans, fontWeight: weight, fontSize: size, lineHeight: 1.08, color, letterSpacing: "-0.02em",
            opacity: interpolate(frame, [f, f + 12], [0, 1], CLAMP),
            transform: `translateY(${interpolate(frame, [f, f + 12], [size * 0.4, 0], CLAMP)}px)`,
          }}>{w}</span>
        );
      })}
    </div>
  );
};

export const Sub: React.FC<{ text: string; at: number; size: number; out?: number; color?: string }> = ({ text, at, size, out, color = COLORS.textDim }) => {
  const style = useReveal(at, out, 14);
  return <div style={{ ...style, fontFamily: FONT.sans, fontWeight: 500, fontSize: size, lineHeight: 1.35, color }}>{text}</div>;
};

/** A real screenshot of the app inside a simple phone frame. `width` is the screen's width in pixels. */
export const Phone: React.FC<{ shot: string; width: number; style?: React.CSSProperties; shift?: number }> = ({ shot, width, style, shift = 0 }) => {
  const height = width * (844 / 390);
  const pad = Math.round(width * 0.035);
  return (
    <div style={{
      width: width + pad * 2, height: height + pad * 2, borderRadius: width * 0.14, padding: pad, background: "#05080f",
      boxShadow: "0 40px 120px rgba(0,0,0,0.55), 0 0 0 2px rgba(255,255,255,0.12) inset", ...style,
    }}>
      <div style={{ width, height, borderRadius: width * 0.115, overflow: "hidden", background: COLORS.page, position: "relative" }}>
        <Img src={staticFile(`shots/${shot}.png`)} style={{ width, height, objectFit: "cover", objectPosition: `0 ${shift}px` }} />
      </div>
    </div>
  );
};

/** One of the two stamps the app uses everywhere: what the AI said, what code confirmed. */
export const Stamp: React.FC<{ who: "ai" | "code"; size: number }> = ({ who, size }) => (
  <span style={{
    display: "inline-block", padding: `${size * 0.12}px ${size * 0.42}px`, borderRadius: size * 0.3, fontFamily: FONT.sans, fontWeight: 800,
    fontSize: size, letterSpacing: "0.04em", background: who === "ai" ? COLORS.navy : COLORS.cyan, color: who === "ai" ? "#fff" : "#00263f",
    boxShadow: who === "ai" ? `0 0 0 2px ${COLORS.cyan} inset` : "none",
  }}>{who === "ai" ? "AI" : "CODE"}</span>
);

export const Chip: React.FC<{ label: string; tone: "green" | "red" | "amber"; size: number; style?: React.CSSProperties }> = ({ label, tone, size, style }) => {
  const c = tone === "green" ? [COLORS.greenSoft, COLORS.green] : tone === "red" ? [COLORS.redSoft, COLORS.red] : ["rgba(255,179,64,0.18)", COLORS.amber];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: size * 0.4, padding: `${size * 0.35}px ${size * 0.9}px`, borderRadius: 999,
      background: c[0], color: c[1], fontFamily: FONT.sans, fontWeight: 700, fontSize: size, border: `1.5px solid ${c[1]}`, ...style }}>{label}</span>
  );
};

/** A slow glow behind each scene so the film reads as one piece. */
export const Backdrop: React.FC<{ tint?: number }> = ({ tint = 0.5 }) => {
  const frame = useCurrentFrame();
  const x = 30 + Math.sin(frame / 90) * 8;
  return (
    <AbsoluteFill style={{
      background: `radial-gradient(900px 700px at ${x}% 30%, rgba(0,186,242,${0.14 * tint}), transparent 70%), radial-gradient(1100px 800px at 85% 90%, rgba(0,70,160,0.5), transparent 70%), ${COLORS.bg}`,
    }} />
  );
};

/** A footnote every scene that shows money carries, so no figure is read as real. */
export const Footnote: React.FC<{ text?: string }> = ({ text = "Concept for Paytm. Fictional sample data. Not an official Paytm product." }) => {
  const v = useVertical();
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: v ? 56 : 34, textAlign: "center", fontFamily: FONT.sans, fontSize: v ? 26 : 20, color: "rgba(255,255,255,0.45)" }}>{text}</div>
  );
};

export const useSpring = (delay: number, config = { damping: 200 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay, fps, config });
};

/** A scene lays out as text beside a phone on 16:9 and text above a phone on 9:16. */
export const Split: React.FC<{ text: React.ReactNode; phone: React.ReactNode }> = ({ text, phone }) => {
  const v = useVertical();
  return v ? (
    <AbsoluteFill style={{ padding: "150px 70px 130px", flexDirection: "column", alignItems: "center", gap: 50 }}>
      <div style={{ width: "100%" }}>{text}</div>
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "0 40px" }}>{phone}</div>
    </AbsoluteFill>
  ) : (
    <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 130, padding: "0 140px" }}>
      <div style={{ width: 820 }}>{text}</div>
      <div>{phone}</div>
    </AbsoluteFill>
  );
};
