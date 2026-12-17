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

export interface CleanupResult {
  blocks?: import('../local-typeset/cleanup-capture.js').CapturedCleanup[];
  overlay: Blob | null;
  skipped: number[];
  added: DialogueEntry[];
  rejected: number[];
}

export interface HistoryState {
  entries: DialogueEntry[];
  unplaced: string[];
  font: string;
}

export interface HistorySnapshot {
  state: HistoryState;
  index: number;
  label: string;
}

export interface PageHistory {
  current: string;
  past: HistorySnapshot[];
  future: HistorySnapshot[];
}

export interface PageState {
  scene?: ImageScene;
  sfxMode?: SfxMode;
  image: File;
  clean: Blob | null;
  baseClean?: Blob | null;
  paint?: Blob | null;
  mask?: Blob | null;
  entries: DialogueEntry[];
  unplaced?: string[];
  font: string;
  sourceLang?: SourceLanguage;
  language: TargetLanguage;
  readingOrder?: ReadingOrder;
  keepScreentone: boolean;
  cleanupStrategy?: CleanupStrategy;
  cleanKey?: string;
  cleanupSkipped: number[];
  baseSkipped?: number[];
  cleanupMode?: CleanupMode;
  history?: PageHistory;
  output?: Blob;
  overflow?: number[];
  expandedRooms?: Map<DialogueEntry, NormalizedBox>;
  index?: number;
  manual?: boolean;
  script?: boolean;
  ocr?: boolean;
  recognized?: DetectedLayoutEntry[];
  translated?: TranslationOutput;
  styled?: DialogueEntry[];
  flush?: () => Promise<void>;
  flushOnClose?: () => Promise<void>;
  refreshFonts?: () => void;
  renumber?: (next: number) => void;
  close?: () => void;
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

export interface TranslationOutput {
  scene?: ImageScene;
  entries: DialogueEntry[];
  unplaced?: string[];
  script?: boolean;
  ocr?: boolean;
  sourceLang?: SourceLanguage;
  language?: TargetLanguage;
  font?: string;
  clean?: Blob | null;
  cleanupSkipped?: number[];
}

export type TranslationProvider = (
  image: File,
  progress: ProgressCallback,
  detected?: DetectedLayoutEntry[],
) => Promise<TranslationOutput>;

export type LocalTranslationMode = 'index-translate-9b' | 'jvr' | 'jvr-lite' | 'jvr-9-quality' | 'hy-mt3-vi' | 'hy-mt3';
export type SfxMode = 'keep' | 'remove';
export type ApiKeyProvider = 'gemini' | 'openai' | 'openrouter' | 'deepseek' | 'groq' | 'claude' | 'custom';

export interface ApiKeyConfig {
  provider: ApiKeyProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  sendImage?: boolean;
  chapterPrepass?: boolean;
}

export interface TypesetSettings {
  liveTab?: boolean;
  signal?: AbortSignal;
  sfxMode?: SfxMode;
  translationModel?: LocalTranslationMode;
  apiKeyConfig?: ApiKeyConfig;
  sourceLang?: SourceLanguage;
  language: TargetLanguage;
  target?: TargetLanguage;
  guide?: string;
  instructions?: string;
  /** Explicit local memory scope for this job. The empty string disables per-series memory. */
  series?: string;
  keepScreentone?: boolean;
  cleanupStrategy?: CleanupStrategy;
  readingOrder?: ReadingOrder;
  pageCount?: number;
  pageIndex?: number;
  surface?: string;
  provider?: TranslationProvider;
  draft?: TranslationOutput;
  prefetchedRegions?: DetectedLayoutEntry[];
  onRecognized?: (regions: DetectedLayoutEntry[]) => void;
  translationFeature?: string;
  onDetection?: (surface: string) => void;
  onSave?: (saved: SavedPageData) => Promise<void>;
  reportFeature?: (name: string) => void;
}

export interface SavedPageData {
  scene?: ImageScene;
  cleanupStrategy?: CleanupStrategy;
  baseClean?: Blob | null;
  baseSkipped?: number[];
  sfxMode?: SfxMode;
  entries: DialogueEntry[];
  font: string;
  unplaced?: string[];
  clean: Blob | null;
  cleanKey?: string;
  cleanupSkipped: number[];
  sourceLang?: SourceLanguage;
  language: TargetLanguage;
  keepScreentone: boolean;
  cleanupMode?: CleanupMode;
  readingOrder?: ReadingOrder;
  script?: boolean;
  ocr?: boolean;
  history?: PageHistory;
  paint?: Blob;
  mask?: Blob;
}

/** Cropped, page-pixel-aligned rasters. PNG alpha is the authoritative selection. */
export interface BlockRaster {
  box: PixelBox;
  blob: Blob;
}

export interface ImageBlock {
  id: string;
  geometry: string;
  mask?: BlockRaster;
  /** Background proven during mask detection, reusable without a generative model. */
  paper?: [number, number, number];
  cleanup?: BlockRaster;
  locked?: boolean;
  status: 'detected' | 'cleaned' | 'needs-mask' | 'original';
}

export interface SceneSnapshot {
  blocks: ImageBlock[];
  label: string;
  retouch?: Blob;
  /** Preserved page overlay from older projects. */
  base?: Blob | null;
}

export interface ImageScene extends SceneSnapshot {
  version: 1;
  width: number;
  height: number;
  revision: number;
  past: SceneSnapshot[];
  future: SceneSnapshot[];
}
