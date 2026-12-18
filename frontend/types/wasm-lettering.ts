import type {
  DialogueEntry,
  NormalizedBox,
  PixelBox,
  PsdTextSpec,
  TargetLanguage,
} from './domain.js';
import type { BalloonContour, LayoutLayerSpec, LayoutPosition, LayoutResult } from './wasm.js';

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

export interface ArcGlyphPlacement {
  dx: number;
  dy: number;
  angle: number;
}

export interface VerticalPaintPlan {
  drawSize: number;
  cx: number;
  cy: number;
  topY: number;
  bottomY: number;
  rotateDeg: number;
  shadowBlur: number;
  shadowOffsetY: number;
  glyphs: Array<{ glyph: string; x: number; y: number; rot90: boolean }>;
}

export interface CanvasLineMetric {
  width: number;
  spacedWidth: number;
  actualBoundingBoxLeft: number;
  actualBoundingBoxRight: number;
  actualBoundingBoxAscent: number;
  actualBoundingBoxDescent: number;
}

export interface LayerBoundsPlan {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  textSpec: PsdTextSpec | null;
}

export interface LetteringCoreExports {
  pdf_reset(): void;
  pdf_input(length: number): number;
  pdf_add_page(width: number, height: number): number;
  pdf_finish(): number;
  pdf_output(): number;
}

export const LetteringJsonOp = {
  COMPOUND_GAPS: 70,
  BALANCE_MANGA_VI: 71,
  CONTOUR_ROWS: 72,
  CAN_OPEN_SFX_ROOM: 73,
  PLAN_SFX_PROBES: 74,
  RESOLVE_SFX_ROOMS: 75,
  ELONGATED_STRIP_CHUNKS: 76,
  REGION_CONTRAST: 77,
  VERTICAL_COLUMNS: 78,
  ARC_GLYPH_PLACEMENTS: 79,
  VERTICAL_PAINT_PLAN: 80,
  PLAN_LAYER_BOUNDS: 81,
  PREPARE_STYLED_ENTRIES: 82,
  FINALIZE_PRINTABLE_ENTRIES: 83,
  SERIALIZE_SCENE: 85,
  DESERIALIZE_SCENE: 86,
  BUILD_PROJECT_MANIFEST: 87,
  VALIDATE_PROJECT_MANIFEST: 88,
  LEGACY_REGIONS_TO_ENTRIES: 89,
  FILTER_SORT_IMAGE_ARCHIVE: 90,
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
  77: {
    req: { width: number; height: number; box: NormalizedBox };
    res: { dark: boolean; luma: number };
  };
  78: {
    req: { text: string; maxCharsPerCol: number };
    res: string[][];
  };
  79: {
    req: { widths: readonly number[]; spacing: number; curve: number };
    res: ArcGlyphPlacement[];
  };
  80: {
    req: LayoutPosition;
    res: VerticalPaintPlan | null;
  };
  81: {
    req: {
      position: LayoutPosition;
      layer: LayoutLayerSpec;
      pageWidth: number;
      pageHeight: number;
      lineMetrics: CanvasLineMetric[];
    };
    res: LayerBoundsPlan;
  };
  82: {
    req: {
      entries: readonly DialogueEntry[];
      width: number;
      height: number;
      family: string;
      defaultFont: string;
      automaticVi: boolean;
    };
    res: {
      display: boolean[];
      needsDisplayFont: boolean;
      automaticViFlags: boolean[];
    };
  };
  83: {
    req: {
      entries: readonly DialogueEntry[];
      cleanupSkipped: readonly number[];
      language: TargetLanguage;
    };
    res: DialogueEntry[];
  };
  85: {
    req: { scene: unknown; prefix: string };
    res: unknown;
  };
  86: {
    req: { value: unknown; prefix: string };
    res: { ok: true; scene: unknown; assets: string[] } | { ok: false; error: string };
  };
  87: {
    req: { pages: unknown[] };
    res: Record<string, unknown>;
  };
  88: {
    req: { manifest: unknown };
    res:
      | { ok: true; project: { version: number; pages: Array<Record<string, unknown>> } }
      | { ok: false; error: string };
  };
  89: {
    req: { regions: unknown[]; width: number; height: number };
    res: { entries: DialogueEntry[]; cleanKey: string; font: string };
  };
  90: {
    req: { names: string[]; fileName: string; maxPages: number };
    res:
      | { ok: true; entries: Array<{ entryName: string; uniqueName: string; mimeType: string }> }
      | { ok: false; error: string };
  };
}
