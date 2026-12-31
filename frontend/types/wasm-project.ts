import type {
  CleanupMode,
  CleanupStrategy,
  DialogueEntry,
  NormalizedBox,
  PageHistory,
  PageState,
  ReadingOrder,
  SfxMode,
  SourceLanguage,
  TargetLanguage,
} from './domain.js';

type ProjectWasmPtr = number;
type ProjectWasmBool = number;

export interface ProjectCoreExports {
  prepare_project_bytes(len: number): ProjectWasmPtr;
  project_ops_output_ptr(): ProjectWasmPtr;
  project_size_within_limit(bytes: number): ProjectWasmBool;
  project_max_pages_valid(maxPages: number): ProjectWasmBool;
  project_file_extension(nameLen: number): number;
  project_psd_update_type_data(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
    origLeft: number,
    origTop: number,
    dataLen: number,
  ): ProjectWasmBool;
  project_parse_hex_rgb(colorLen: number): number;
}

export const ProjectJsonOp = {
  BUILD_MANIFEST: 70,
  VALIDATE_MANIFEST: 71,
  LEGACY_REGIONS: 72,
  FILTER_IMAGE_ARCHIVE: 73,
  NAME_IMAGE_ARCHIVE: 74,
  BATCH_NAMES: 80,
  PAGE_EXPORT_STEMS: 81,
} as const;

export type ProjectJsonOpCode = (typeof ProjectJsonOp)[keyof typeof ProjectJsonOp];

interface ValidatedStudioFrame {
  name: string;
  bounds: NormalizedBox;
}

interface ValidatedV2PagePlan {
  base: string;
  raw: string;
  name: string;
  rawMime: string;
  studioFrames: ValidatedStudioFrame[];
  clean: string | null;
  baseClean: string | null;
  baseCleanSameAsClean: boolean;
  paint: string | null;
  mask: string | null;
  entries: DialogueEntry[];
  font: string;
  cleanupSkipped: number[];
  baseSkipped: number[];
  completedStages: PageState['completedStages'] | null;
  history: PageHistory | null;
  cleanupMode: CleanupMode | null;
  cleanupStrategy: CleanupStrategy;
  language: TargetLanguage;
  readingOrder: ReadingOrder;
  sfxMode: SfxMode;
  sourceLang: SourceLanguage;
  keepScreentone: boolean;
  cleanKey: string | null;
  unplaced: string[];
  manual: boolean;
  script: boolean;
  ocr: boolean;
}

interface ValidatedLegacyLayerPlan {
  path: string;
  blend: GlobalCompositeOperation;
  opacity: number;
}

interface ValidatedLegacyPagePlan {
  raw: string;
  name: string;
  rawMime: string;
  layers: ValidatedLegacyLayerPlan[];
  regions: unknown[];
}

type ValidateManifestResponse =
  | { ok: false; error: string }
  | { ok: true; version: 2 | 3; pages: ValidatedV2PagePlan[]; glossary: string }
  | { ok: true; version: 1; pages: ValidatedLegacyPagePlan[] };

export interface ProjectJsonContract {
  70: {
    req: { pages: unknown[]; glossary?: string };
    res: { app: 'Lilyzono'; version: 3; pages: unknown[]; glossary?: string };
  };
  71: {
    req: unknown;
    res: ValidateManifestResponse;
  };
  72: {
    req: { regions: unknown[]; width: number; height: number };
    res: { entries: DialogueEntry[]; cleanKey: string; font: string };
  };
  73: {
    req: { names: string[]; fileName: string; maxPages: number | null; infiniteMax?: boolean };
    res: { ok: true; entries: string[] } | { ok: false; error: string };
  };
  74: {
    req: { entries: string[] };
    res: Array<{ uniqueName: string; mimeType: string }>;
  };
  80: {
    req: { id: number; label: string; pages: string[] };
    res: { chapter: string; pages: string[] };
  };
  81: { req: string[]; res: string[] };
}
