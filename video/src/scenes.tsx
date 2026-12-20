import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { CLAMP, COLORS, FONT, SCENE } from "./tokens";
import { Backdrop, Chip, Footnote, Phone, Split, Stamp, Sub, Words, useReveal, useSpring, useVertical } from "./parts";

const useSizes = () => {
  const v = useVertical();
  return { v, h1: v ? 104 : 92, sub: v ? 38 : 32, phone: v ? 450 : 404 };
};

/** Counts up to `to` with an Indian-style thousands grouping. */
const Count: React.FC<{ to: number; from?: number; start: number; len?: number; prefix?: string }> = ({ to, from = 0, start, len = 36, prefix = "" }) => {
  const frame = useCurrentFrame();
  const n = Math.round(interpolate(frame, [start, start + len], [from, to], CLAMP));
  return <>{prefix}{n.toLocaleString("en-IN")}</>;
};

// 1. The hook ---------------------------------------------------------------------------------------------------------
export const Hook: React.FC = () => {
  const { v } = useSizes();
  const size = v ? 120 : 112;
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", padding: v ? "0 80px" : "0 200px" }}>
      <Backdrop tint={0.4} />
      <div style={{ display: "flex", flexDirection: "column", gap: 26, alignItems: "center" }}>
        <Words text="You paid the hospital bill." at={8} size={size} align="center" out={74} />
      </div>
      <div style={{ position: "absolute", display: "flex", flexDirection: "column", gap: 26, alignItems: "center", padding: v ? "0 80px" : "0 200px" }}>
        <Words text="Then the claim" at={84} size={size} align="center" />
        <Words text="came back short." at={96} size={size} color={COLORS.red} align="center" />
      </div>
      <Footnote text="Sample claim. Fictional data." />
    </AbsoluteFill>
  );
};

// 2. The problem ------------------------------------------------------------------------------------------------------
const PROBLEMS = ["A discharge date that does not match", "A prescription that is missing", "A room above the policy limit"];
export const Problem: React.FC = () => {
  const { v, h1, sub } = useSizes();
  const frame = useCurrentFrame();
  const total = useReveal(86);
  return (
    <AbsoluteFill style={{ justifyContent: "center", padding: v ? "0 80px" : "0 200px" }}>
      <Backdrop tint={0.3} />
      <div style={{ display: "flex", flexDirection: v ? "column" : "row", gap: v ? 70 : 120, alignItems: v ? "flex-start" : "center" }}>
        <div style={{ flex: 1 }}>
          <Words text="Small things." at={4} size={h1} />
          <div style={{ height: 14 }} />
          <Words text="Costly gaps." at={20} size={h1} color={COLORS.red} />
          <div style={{ height: 44, }} />
          {PROBLEMS.map((p, i) => {
            const s = useRevealAt(34 + i * 14);
            return (
              <div key={p} style={{ ...s, display: "flex", alignItems: "center", gap: 18, marginBottom: 16, fontFamily: FONT.sans, fontSize: sub, fontWeight: 600, color: COLORS.text }}>
                <span style={{ width: 16, height: 16, borderRadius: 99, background: COLORS.red, flex: "none" }} />{p}
              </div>
            );
          })}
        </div>
        <div style={{ ...total, padding: "40px 54px", borderRadius: 28, background: "rgba(255,255,255,0.07)", border: "1.5px solid rgba(255,255,255,0.16)", minWidth: v ? 0 : 560 }}>
          <div style={{ fontFamily: FONT.sans, fontSize: sub * 0.85, color: COLORS.textDim, fontWeight: 600 }}>Where this sample claim could leak</div>
          <div style={{ fontFamily: FONT.sans, fontWeight: 800, fontSize: v ? 150 : 140, color: COLORS.text, letterSpacing: "-0.03em", lineHeight: 1.1 }}>
            <Count to={15650} start={92} prefix="₹" />
          </div>
          <div style={{ fontFamily: FONT.sans, fontSize: sub * 0.75, color: COLORS.textDim }}>An estimate from the policy and the bill. Your insurer decides.</div>
        </div>
      </div>
      <Footnote text="Sample claim. Fictional data." />
      <div style={{ display: "none" }}>{frame}</div>
    </AbsoluteFill>
  );
};
function useRevealAt(at: number) { return useReveal(at, undefined, 22); }

// 3. The trigger ------------------------------------------------------------------------------------------------------
export const Trigger: React.FC = () => {
  const { h1, sub, phone } = useSizes();
  const p = useSpring(4);
  return (
    <AbsoluteFill>
      <Backdrop />
      <Split
        text={<>
          <Words text="It starts where you pay." at={6} size={h1} />
          <div style={{ height: 30 }} />
          <Sub text="A hospital payment shows up. One tap to check your cover. Nothing is opened until you say yes." at={40} size={sub} />
        </>}
        phone={<Phone shot="01-payment" width={phone} style={{ transform: `translateY(${(1 - p) * 120}px)`, opacity: p }} />}
      />
      <Footnote />
    </AbsoluteFill>
  );
};

// 4. The AI reads, code verifies --------------------------------------------------------------------------------------
export const Reads: React.FC = () => {
  const { v, h1, sub, phone } = useSizes();
  const frame = useCurrentFrame();
  const p = useSpring(4);
  const rows: [string, "green" | "red"][] = [["Room rent limit ₹4,500 a day", "green"], ["A quote that is not in the policy", "red"], ["Sum insured ₹3,00,000", "green"]];
  return (
    <AbsoluteFill>
      <Backdrop />
      <Split
        text={<>
          <Words text="The AI reads your policy." at={6} size={h1} />
          <div style={{ height: 16 }} />
          <Words text="Code checks every quote." at={50} size={h1} color={COLORS.cyan} />
          <div style={{ height: 40 }} />
          {rows.map(([label, tone], i) => {
            const s = useRevealAt(100 + i * 18);
            return (
              <div key={label} style={{ ...s, display: "flex", alignItems: "center", gap: 16, marginBottom: 14 }}>
                <Stamp who="ai" size={sub * 0.62} />
                <span style={{ fontFamily: FONT.sans, fontSize: sub * 0.9, color: COLORS.text, fontWeight: 600 }}>{label}</span>
                <Chip tone={tone} label={tone === "green" ? "Verified" : "Rejected"} size={sub * 0.62}
                  style={{ opacity: interpolate(frame, [124 + i * 18, 134 + i * 18], [0, 1], CLAMP) }} />
              </div>
            );
          })}
          <div style={{ height: 14 }} />
          <Sub text="Any policy wording. Only verified values reach the checks." at={160} size={sub * 0.88} />
        </>}
        phone={<Phone shot="03-reading-panel" width={phone} style={{ transform: `translateY(${(1 - p) * 120}px)`, opacity: p }} />}
      />
      <Footnote />
      <div style={{ display: "none" }}>{String(v)}</div>
    </AbsoluteFill>
  );
};

// 5. The checklist: 62 to 92 -------------------------------------------------------------------------------------------
export const Checklist: React.FC = () => {
  const { h1, sub, phone } = useSizes();
  const frame = useCurrentFrame();
  const p = useSpring(4);
  const swap = interpolate(frame, [112, 128], [0, 1], CLAMP);
  const score = Math.round(interpolate(frame, [112, 150], [62, 92], CLAMP));
  return (
    <AbsoluteFill>
      <Backdrop />
      <Split
        text={<>
          <Words text="Finds the problems" at={6} size={h1} />
          <Words text="before your insurer does." at={16} size={h1} color={COLORS.cyan} />
          <div style={{ height: 36 }} />
          <div style={{ display: "flex", alignItems: "baseline", gap: 24, ...useReveal(44) }}>
            <span style={{ fontFamily: FONT.sans, fontWeight: 800, fontSize: h1 * 1.5, color: score > 62 ? COLORS.green : COLORS.red, letterSpacing: "-0.03em" }}>{score}</span>
            <span style={{ fontFamily: FONT.sans, fontSize: sub, color: COLORS.textDim }}>/ 100 readiness</span>
          </div>
          <Sub text="First upload: 8 of 12 checks. A date mismatch and a missing prescription." at={60} out={108} size={sub * 0.9} />
          <div style={{ height: -sub, marginTop: -sub * 1.5 }} />
          <Sub text="With corrected documents (sample): 10 of 12." at={118} size={sub * 0.9} />
          <div style={{ height: 22 }} />
          <Sub text="A score from checks, not a prediction. Your insurer decides." at={150} size={sub * 0.78} />
        </>}
        phone={
          <div style={{ position: "relative", transform: `translateY(${(1 - p) * 120}px)`, opacity: p }}>
            <Phone shot="05-checklist-top" width={phone} />
            <div style={{ position: "absolute", inset: 0, opacity: swap }}><Phone shot="07-checklist-fixed" width={phone} /></div>
          </div>
        }
      />
      <Footnote text="Concept for Paytm. Fictional sample data. The second state uses sample corrected documents." />
    </AbsoluteFill>
  );
};

// 6. The insurer's letter ---------------------------------------------------------------------------------------------
export const Letter: React.FC = () => {
  const { h1, sub, phone } = useSizes();
  const p = useSpring(4);
  const lines: [React.ReactNode, string][] = [
    [<Stamp key="a" who="ai" size={sub * 0.62} />, "Each deduction matched to a policy clause"],
    [<Stamp key="b" who="code" size={sub * 0.62} />, "Clause quote confirmed inside the policy"],
    [<Stamp key="c" who="code" size={sub * 0.62} />, "Room rent recomputed: our calculation agrees, ₹12,450"],
  ];
  return (
    <AbsoluteFill>
      <Backdrop />
      <Split
        text={<>
          <Words text="Insurer's letter?" at={6} size={h1} />
          <Words text="Decoded." at={20} size={h1} color={COLORS.cyan} />
          <div style={{ height: 36 }} />
          {lines.map(([stamp, label], i) => {
            const s = useRevealAt(54 + i * 22);
            return <div key={label} style={{ ...s, display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>{stamp}<span style={{ fontFamily: FONT.sans, fontSize: sub * 0.9, fontWeight: 600, color: COLORS.text }}>{label}</span></div>;
          })}
          <div style={{ height: 10 }} />
          <Sub text="In English, Hindi or Kannada, with a reply you can send. It says what may be worth questioning, never that you will win." at={126} size={sub * 0.8} />
        </>}
        phone={<Phone shot="11-letter-deductions" width={phone} style={{ transform: `translateY(${(1 - p) * 120}px)`, opacity: p }} />}
      />
      <Footnote />
    </AbsoluteFill>
  );
};

// 7. One claim-ready PDF ----------------------------------------------------------------------------------------------
const ANNEXES = ["Request letter", "Hospital bill", "Payment receipt", "Discharge summary", "Prescription", "Investigation report", "Pharmacy bill"];
export const Pdf: React.FC = () => {
  const { v, h1, sub } = useSizes();
  const frame = useCurrentFrame();
  const done = useSpring(130);
  const w = v ? 560 : 500;
  return (
    <AbsoluteFill style={{ justifyContent: "center", padding: v ? "0 70px" : "0 160px" }}>
      <Backdrop />
      <div style={{ display: "flex", flexDirection: v ? "column" : "row", alignItems: "center", gap: v ? 70 : 90 }}>
        <div style={{ flex: 1 }}>
          <Words text="One PDF." at={6} size={h1} />
          <Words text="Ready to send." at={18} size={h1} color={COLORS.cyan} />
          <div style={{ height: 30 }} />
          <Sub text="The request letter, then every document attached and labelled. Nothing to attach again." at={46} size={sub} />
          <div style={{ height: 16 }} />
          <Sub text="You send it yourself. Your files are never stored." at={150} size={sub * 0.82} />
        </div>
        <div style={{ position: "relative", width: w, height: 500 }}>
          {ANNEXES.map((label, i) => {
            const at = 30 + i * 11;
            const t = interpolate(frame, [at, at + 22], [0, 1], CLAMP);
            const y = i * 72;
            return (
              <div key={label} style={{
                position: "absolute", left: (1 - t) * 260, top: y, width: w, padding: "14px 22px", borderRadius: 16, opacity: t, whiteSpace: "nowrap",
                background: i === 0 ? COLORS.cyan : "rgba(255,255,255,0.94)", color: i === 0 ? "#00263f" : COLORS.navy,
                fontFamily: FONT.sans, fontWeight: 700, fontSize: v ? 26 : 24, boxShadow: "0 14px 40px rgba(0,0,0,0.35)",
              }}>{i === 0 ? label : `Annexure ${i}: ${label}`}</div>
            );
          })}
          <div style={{ position: "absolute", left: -20, right: -20, bottom: -96, textAlign: "center", opacity: done, transform: `scale(${0.9 + 0.1 * done})` }}>
            <span style={{ display: "inline-block", padding: "16px 34px", borderRadius: 999, background: COLORS.green, color: "#032a14", fontFamily: FONT.mono, fontWeight: 700, fontSize: v ? 34 : 30 }}>claim_ready.pdf</span>
          </div>
        </div>
      </div>
      <Footnote />
    </AbsoluteFill>
  );
};

// 8. The close --------------------------------------------------------------------------------------------------------
export const Close: React.FC = () => {
  const { v } = useSizes();
  const size = v ? 112 : 108;
  const fade = interpolate(useCurrentFrame(), [SCENE.close - 24, SCENE.close], [1, 0], CLAMP);
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", padding: "0 80px", opacity: fade }}>
      <Backdrop tint={0.8} />
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 28 }}>
        <Words text="AI proposes." at={6} size={size} align="center" />
        <Words text="Code verifies." at={24} size={size} color={COLORS.cyan} align="center" />
        <div style={{ height: 24 }} />
        <Sub text="Claim Companion" at={70} size={v ? 64 : 56} color={COLORS.text} />
        <Sub text="Concept for the Paytm Build for India hackathon, Theme 4: Insurance" at={90} size={v ? 34 : 28} />
        <Sub text="Team Larping Posers" at={104} size={v ? 40 : 34} color={COLORS.text} />
        <Sub text="Fictional sample data. Not an official Paytm product." at={124} size={v ? 28 : 22} />
      </div>
    </AbsoluteFill>
  );
};
