import type { DialogueEntry, NormalizedBox, PixelBox } from './domain.js';
import type { BalloonContour, LayoutResult } from './wasm.js';

export interface SfxProbePlan {
  index: number;
  left: number;
  top: number;
  bottom: number;
  laneWidth: number;
  laneHeight: number;
  anchor: number;
  anchorOffset: number;
  margin: number;
  originalWidth: number;
  rects: Array<[number, number, number, number]>;
}

export interface SfxProbeSpan {
  index: number;
  left: number;
  top: number;
  bottom: number;
  anchor: number;
  margin: number;
  originalWidth: number;
  span: number;
}

export interface SfxResolvedRoom {
  index: number;
  room: NormalizedBox | null;
  pixel: PixelBox | null;
}

export interface LetteringCoreExports {}

export const LetteringJsonOp = {
  COMPOUND_GAPS: 70,
  BALANCE_MANGA_VI: 71,
  CONTOUR_ROWS: 72,
  CAN_OPEN_SFX_ROOM: 73,
  PLAN_SFX_PROBES: 74,
  RESOLVE_SFX_ROOMS: 75,
  ELONGATED_STRIP_CHUNKS: 76,
} as const;

export type LetteringJsonOpCode = (typeof LetteringJsonOp)[keyof typeof LetteringJsonOp];

export interface LetteringJsonContract {
  70: {
    req: { text: string };
    res: number[];
  };
  71: {
    req: {
      text: string;
      lines: string[];
      available: number;
      rowWidths?: readonly number[];
    };
    res: string[];
  };
  72: {
    req: { width: number; height: number; x: number; y: number };
    res: BalloonContour;
  };
  73: {
    req: { entry: DialogueEntry };
    res: boolean;
  };
  74: {
    req: {
      width: number;
      height: number;
      entries: readonly DialogueEntry[];
      layout: LayoutResult;
      scale: number;
    };
    res: { probes: SfxProbePlan[] };
  };
  75: {
    req: {
      width: number;
      height: number;
      scale: number;
      probes: SfxProbeSpan[];
    };
    res: { resolved: SfxResolvedRoom[] };
  };
  76: {
    req: { box: PixelBox };
    res: PixelBox[];
  };
}
