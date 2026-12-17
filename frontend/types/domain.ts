export interface RawBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

declare const normalizedBrand: unique symbol;
declare const pixelBrand: unique symbol;

export type NormalizedBox = RawBox & { readonly [normalizedBrand]: true };
export type PixelBox = RawBox & { readonly [pixelBrand]: true };

export const asNormalizedBox = (box: RawBox): NormalizedBox => box as NormalizedBox;
export const asPixelBox = (box: RawBox): PixelBox => box as PixelBox;

export type Point = [number, number];
export type Polygon = Point[];
export type BoxBoundsTuple = [number, number, number, number];

export type DialogueKind = 'dialogue' | 'free_text';
export type FontRole = 'normal' | 'thought' | 'square' | 'sfx';
export type TextAlign = 'left' | 'center' | 'right';
export type TextShape = '' | 'block' | 'ellipse' | 'diamond';
export type CleanupMode = 'all' | 'typeset';
export type CleanupStrategy = 'safe' | 'koharu' | 'medium';
export type SourceLanguage = 'ja' | 'ko' | 'zh' | 'auto';
export type TargetLanguage = 'en' | 'vi';
export type ReadingOrder = 'rtl' | 'ltr';

export interface EntryStyle {
  font?: string;
  size?: number;
  leading?: number;
  fill?: [number, number, number];
  strokeFill?: [number, number, number];
  stroke?: number;
  align?: TextAlign;
  bold?: boolean;
  italic?: boolean;
  shape?: TextShape;
  rotate?: number;
  shadow?: boolean;
  uppercase?: boolean;
  mangaVi?: boolean;
  /** Let the fitter scale a display outline with the final glyph size. */
  displayLettering?: boolean;
  letterSpacing?: number;
  vertical?: boolean;
  fillEnd?: [number, number, number];
  curve?: number;
}

export interface DialogueEntry {
  /** Transient native-resolution model mask; persisted as an ImageScene block. */
  layoutMask?: BlockRaster;
  layoutSource?: NormalizedBox;
  layoutModel?: 'koharu-highres';
  /** Stable scene identity, independent of reading order and lettering edits. */
  id?: string;
  ja: string;
  translation: string;
  source: NormalizedBox;
  room: NormalizedBox;
  kind: DialogueKind;
  manual?: boolean;
  roomEdited?: boolean;
  visible?: boolean;
  label?: number;
  score?: number;
  balloon?: NormalizedBox;
  panel?: NormalizedBox;
  polygon?: Polygon;
  outlinedEffect?: boolean;
  corroboratedSmall?: boolean;
  preserveCaption?: boolean;
  fontRole?: FontRole;
  shape?: TextShape;
  style?: EntryStyle;
}

export type DetectedLayoutEntry = Omit<DialogueEntry, 'translation'> & { translation?: string };

export interface CleanupRegionInput {
  source: NormalizedBox;
  kind?: DialogueKind;
  polygon?: Polygon;
  outlinedEffect?: boolean;
  corroboratedSmall?: boolean;
  balloon?: NormalizedBox;
  /** Dialogue already read by the translation OCR pass inside a detected balloon. */
  recognizedDialogue?: boolean;
}

export interface OcrEvidenceRead {
  text: string;
  confidence: number;
  ink?: number;
}

export interface PsdTextData {
  text: string;
  shapeType?: string;
  boxBounds: [number, number, number, number];
  transform: [number, number, number, number, number, number];
  style: {
    font: { name: string };
    fontSize: number;
    leading: number;
    fauxBold?: boolean;
    fauxItalic?: boolean;
    fillColor: { r: number; g: number; b: number };
  };
  paragraphStyle: { justification: TextAlign };
}

export interface PsdStrokeEffect {
  enabled?: boolean;
  position?: string;
  fillType?: string;
  blendMode?: string;
  opacity?: number;
  size: { units?: string; value: number };
  color: { r: number; g: number; b: number };
}

export interface LayerNode {
  name: string;
  visible: boolean;
  opacity: number;
  blend: string;
  index?: number;
  width: number;
  height: number;
  left: number;
  top: number;
  angle: number;
  ink: HTMLCanvasElement;
  text: string | null;
  typeData?: Uint8Array;
  originalLeft?: number;
  originalTop?: number;
  size: number;
  font: string;
  color: string;
  children?: LayerNode[];
}

export interface PsdDocument {
  width: number;
  height: number;
  simplified?: boolean;
  layers: LayerNode[];
}

export interface PsdTextSpec {
  text: string;
  font: string;
  size: number;
  leading: number;
  bounds: [number, number, number, number];
  transform?: [number, number, number, number, number, number];
  fill: [number, number, number];
  align: TextAlign;
  italic: boolean;
  bold: boolean;
  stroke?: { width: number; color: [number, number, number] };
  letterSpacing?: number;
  vertical?: boolean;
  shadow?: boolean;
  fillEnd?: [number, number, number];
  curve?: number;
}

export interface PsdExportLayer {
  name: string;
  visible?: boolean;
  opacity?: number;
  blend?: string;
  offsetX?: number;
  offsetY?: number;
  canvas?: HTMLCanvasElement | null;
  text?: PsdTextData;
  textSpec?: PsdTextSpec;
  effects?: { stroke?: PsdStrokeEffect[] };
  typeData?: Uint8Array;
  children?: PsdExportLayer[];
}

export type ProgressCallback = (message: string) => void;

export type DrawMask = (target: OffscreenCanvasRenderingContext2D) => void;

export interface CleanupGroup {
  source: PixelBox;
  manual: boolean;
  balloon: PixelBox | false | null | undefined;
  panel?: PixelBox | null;
  interior?: { mask: OffscreenCanvas; x: number; y: number } | null;
  protected?: boolean;
  confirmedInk?: DrawMask;
}

export interface RedrawPiece {
  box: PixelBox;
  drawMask: DrawMask;
  index?: number;
}

export interface RedrawWindow {
  box: PixelBox;
  panel?: PixelBox | null;
  regions: RedrawPiece[];
}

export interface CleanupBudget {
  allows(milliseconds: number): boolean;
  redrawTime(area: number): number;
  record(area: number, ms: number): void;
}

/** Cropped, page-pixel-aligned rasters. PNG alpha is the authoritative selection. */
export interface BlockRaster {
  box: PixelBox;
  blob: Blob;
}
