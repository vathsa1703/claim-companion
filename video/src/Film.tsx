import React from "react";
import { AbsoluteFill, Audio, Sequence, Series, staticFile } from "remotion";
import { COLORS, FONT, SCENE } from "./tokens";
import { VerticalLayoutContext } from "./vertical-context";
import { Checklist, Close, Hook, Letter, Pdf, Problem, Reads, Trigger } from "./scenes";

/** One narration line, starting a few frames into its scene. Voice: Piper "ljspeech" (public domain data), made by scripts/make_vo.py. */
const Voice: React.FC<{ name: string }> = ({ name }) => (
  <Sequence from={3} layout="none"><Audio src={staticFile(`audio/vo-${name}.wav`)} /></Sequence>
);

// Plain <Series>: no overlap, so the total is the exact sum of SCENE and every cue stays where it was written.
export const Film: React.FC = () => (
  <AbsoluteFill style={{ background: COLORS.bg, fontFamily: FONT.sans }}>
    <Series>
      <Series.Sequence durationInFrames={SCENE.hook}><Hook /><Voice name="hook" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.problem}><Problem /><Voice name="problem" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.trigger}><Trigger /><Voice name="trigger" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.ai}><Reads /><Voice name="ai" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.checklist}><Checklist /><Voice name="checklist" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.letter}><Letter /><Voice name="letter" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.pdf}><Pdf /><Voice name="pdf" /></Series.Sequence>
      <Series.Sequence durationInFrames={SCENE.close}><Close /><Voice name="close" /></Series.Sequence>
    </Series>
  </AbsoluteFill>
);

/** The same film in the 9:16 layout: the scenes read the context, nothing is re-edited. */
export const FilmVertical: React.FC = () => (
  <VerticalLayoutContext.Provider value={true}><Film /></VerticalLayoutContext.Provider>
);
