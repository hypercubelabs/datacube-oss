// Tess Cube on the screen: the actual image (sixel) when the terminal shows image; otherwise, the backup drawing on
// meio-bloco. The states and rhythm are the ones of the brand; changing status from "think" waits for the spin to settle.
import { createContext, createElement as h, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Text } from 'ink';
import { TESS_ASPECT, canLeaveThink, halfBlocks, isAnimating, poseKey, rasterTess, tessPose } from './tess-raster.ts';
import type { TessState } from './tess-raster.ts';
import { PIXEL, allocSlot, encodeSixel, placeImage } from './terminal-image.ts';
import type { Graphics } from './terminal-image.ts';

export const GraphicsContext = createContext<Graphics>(PIXEL);
/** Pictures per second of animation: image weighs more than text. */
const FRAME_MS = { sixel: 66, pixel: 50 } as const;

/** Sizes: `large` in opening, `small` in responses, at work and in Proposal. */
export type TessSize = 'large' | 'small';
const ROWS = { sixel: { large: 3, small: 2 }, pixel: { large: 6, small: 3 } } as const;

type Box = { cols: number; rows: number; width: number; height: number };
/** Box of the image pixel (in cells and in pixels). */
function sixelBox(g: Extract<Graphics, { kind: 'sixel' }>, size: TessSize): Box {
  const rows = ROWS.sixel[size], height = rows * g.cellHeight;
  const cols = Math.ceil(height * TESS_ASPECT / g.cellWidth);
  return { cols, rows, width: cols * g.cellWidth, height };
}

/** Box the cube occupies in the layout. In the area that rolls (`stable`) the pixel uses the meio-bloco box, centering the image on it. */
export function tessBox(g: Graphics, size: TessSize): Box {
  if (g.kind === 'sixel' && !g.stable) return sixelBox(g, size);
  const rows = ROWS.pixel[size], height = rows * 2;
  const cols = Math.max(4, Math.ceil(height * TESS_ASPECT));
  return { cols, rows, width: cols, height };
}

// Frames already drawn (the turn repeats): key = rounded pose + size + background.
const frames = new Map<string, string | ReturnType<typeof halfBlocks>>();
function cached<T extends string | ReturnType<typeof halfBlocks>>(key: string, make: () => T): T {
  let v = frames.get(key) as T | undefined;
  if (v === undefined) {
    v = make();
    if (frames.size > 400) frames.delete(frames.keys().next().value!);
    frames.set(key, v);
  }
  return v;
}

/** Shown state now: follows `state`, but exit "think" waits for the room back to settle. */
function useShownState(state: TessState, reduceMotion: boolean, frameMs: number): { shown: TessState; t: number } {
  const [shown, setShown] = useState<{ state: TessState; since: number }>({ state, since: Date.now() });
  const [, setTick] = useState(0);
  const latest = useRef(state);
  latest.current = state;
  const t = (Date.now() - shown.since) / 1000;
  const canSwitch = (): boolean => shown.state !== 'think' || canLeaveThink((Date.now() - shown.since) / 1000, reduceMotion);
  useEffect(() => {
    if (state !== shown.state && canSwitch()) setShown({ state, since: Date.now() });
  }, [state, shown, reduceMotion]);
  const animating = isAnimating(shown.state, t, reduceMotion) || latest.current !== shown.state;
  useEffect(() => {
    if (!animating) return;
    const id = setInterval(() => {
      if (latest.current !== shown.state && canSwitch()) setShown({ state: latest.current, since: Date.now() });
      else setTick(n => n + 1);
    }, frameMs);
    return () => clearInterval(id);
  }, [animating, shown, reduceMotion]);
  return { shown: shown.state, t };
}

export function TessImage({ state, size, reduceMotion }: { state: TessState; size: TessSize; reduceMotion: boolean }): ReactNode {
  const g = useContext(GraphicsContext);
  const slot = useRef<number | null>(null);
  const { shown, t } = useShownState(state, reduceMotion, FRAME_MS[g.kind]);
  const box = tessBox(g, size);
  const pose = tessPose(shown, t, reduceMotion);
  if (g.kind === 'sixel') {
    slot.current ??= allocSlot();
    const img = sixelBox(g, size);
    const data = cached(`s:${poseKey(pose)}:${img.width}x${img.height}:${g.background ?? 'x'}`, () => encodeSixel(rasterTess(pose, img.width, img.height, { background: g.background })));
    // The record is updated during the drawing: Ink's writing comes soon after, in the same cycle.
    const lines = placeImage(slot.current, data, img.cols, img.rows);
    const picture = h(Box, { flexDirection: 'column', flexShrink: 0, width: img.cols }, ...lines.map((l, i) => h(Text, { key: i, wrap: 'truncate' }, l)));
    if (!g.stable) return picture;
    return h(Box, { flexDirection: 'column', flexShrink: 0, width: Math.max(box.cols, img.cols), height: Math.max(box.rows, img.rows), justifyContent: 'center' }, picture);
  }
  const rows = cached(`p:${poseKey(pose)}:${box.width}x${box.height}`, () => halfBlocks(rasterTess(pose, box.width, box.height, { pixel: true })));
  return h(Box, { flexDirection: 'column', flexShrink: 0, width: box.cols },
    ...rows.map((row, i) => h(Text, { key: i, wrap: 'truncate' }, ...row.map((seg, j) => h(Text, { key: j, color: seg.fg, backgroundColor: seg.bg }, seg.text)))));
}

/** Empty cube size place: Old answers line up without repeating the drawing. */
export function TessSpace({ size }: { size: TessSize }): ReactNode {
  return h(Box, { flexShrink: 0, width: tessBox(useContext(GraphicsContext), size).cols });
}
