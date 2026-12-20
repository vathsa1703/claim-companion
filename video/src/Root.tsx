import React from "react";
import { Composition } from "remotion";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadPlexMono } from "@remotion/google-fonts/IBMPlexMono";
import { FPS, HEIGHT, HEIGHT_V, TOTAL_FRAMES, WIDTH, WIDTH_V } from "./tokens";
import { Film, FilmVertical } from "./Film";

// Fonts load once, with explicit weights and subsets.
loadInter("normal", { weights: ["500", "600", "700", "800"], subsets: ["latin"] });
loadPlexMono("normal", { weights: ["700"], subsets: ["latin"] });

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Film" component={Film} durationInFrames={TOTAL_FRAMES} fps={FPS} width={WIDTH} height={HEIGHT} />
    <Composition id="FilmVertical" component={FilmVertical} durationInFrames={TOTAL_FRAMES} fps={FPS} width={WIDTH_V} height={HEIGHT_V} />
  </>
);
