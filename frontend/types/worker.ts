import type {
  CleanupRegionInput,
  CleanupResult,
  CleanupStrategy,
  DetectedLayoutEntry,
  NormalizedBox,
  PixelBox,
  SourceLanguage,
  ImageBlock,
} from './domain.js';
import type { SceneStageInput } from '../page-worker/scene-worker.js';

export interface WorkerScope<TIn, TOut> {
  readonly location: Location;
  onmessage: ((event: MessageEvent<TIn>) => void | Promise<void>) | null;
  postMessage(message: TOut, transfer?: Transferable[]): void;
}

type LayoutDetector = 'highres' | 'legacy';

export interface JapaneseWorkerInputMap {
  'scene-detect': SceneStageInput;
  'scene-inpaint': SceneStageInput;
  'scene-mask': SceneStageInput & { mask: Blob };
  'scene-ocr': SceneStageInput & { sourceLang?: SourceLanguage };
  clean: {
    captureBlocks?: boolean;
    protectedBoxes?: PixelBox[];
    image: Blob;
    entries: CleanupRegionInput[];
    keepScreentone?: boolean;
    strategy?: CleanupStrategy;
    unclippedExtra?: boolean;
    reviewStartedAt?: number;
  };
  'detect-mask': {
    image: Blob;
    dilationPx?: number;
    boxes?: NormalizedBox[];
  };
  'inpaint-mask': {
    cpuOnly?: boolean;
    patchOnly?: boolean;
    image: Blob;
    baseClean?: Blob | null;
    mask: Blob;
    keepScreentone?: boolean;
  };
  'ocr-layout': Blob;
  /** The page after the one that is worked on next. */
  'expect-layout': Blob | undefined;
  layout: {
    prepareCleanup?: boolean;
    cpuOnly?: boolean;
    detector?: LayoutDetector;
    sfxMode?: 'keep' | 'remove';
    sourceLang?: SourceLanguage;
    image: Blob;
    rtl?: boolean;
    recognize?: boolean;
    reviewStartedAt?: number;
  };
  'ocr-regions': {
    image: Blob;
    regions: DetectedLayoutEntry[];
    sourceLang?: SourceLanguage;
  };
}

export type JapaneseWorkerRequest = {
  [K in keyof JapaneseWorkerInputMap]: { type: K; input: JapaneseWorkerInputMap[K] };
}[keyof JapaneseWorkerInputMap];

export interface JapaneseWorkerResultMap {
  'scene-detect': ImageBlock[];
  'scene-inpaint': ImageBlock[];
  'scene-mask': ImageBlock[];
  'scene-ocr': Array<{ id: string; text: string }>;
  clean: CleanupResult;
  'detect-mask': { mask: Blob };
  'inpaint-mask': { overlay: Blob; regionsInpainted: number; fastFilled?: number; screentoneFilled?: number; teleaFilled?: number; lamaInpainted?: number };
  'ocr-layout': DetectedLayoutEntry[];
  'expect-layout': undefined;
  layout: DetectedLayoutEntry[];
  'ocr-regions': string[];
}

export type JapaneseWorkerResponse<T = unknown> =
  | { progress: string; error?: undefined; result?: undefined }
  | { error: string; progress?: undefined; result?: undefined }
  | { result: T; progress?: undefined; error?: undefined };

export interface GlyphGpuWorkerRequest {
  url: string;
  rgb: Float32Array;
  side: number;
  includeBlocks: boolean;
}

export interface SceneGpuWorkerRequest {
  url: string;
  rgb: Float32Array;
  side: number;
}

export type SceneGpuWorkerResponse =
  | { output0: { data: Float32Array; dims: readonly number[] }; output1: { data: Float32Array; dims: readonly number[] }; error?: undefined }
  | { error: string };

export type GlyphGpuWorkerResponse =
  | {
      data: Float32Array;
      blocks?: Float32Array;
      dims: readonly number[];
      warm: boolean;
      duration: number;
      error?: undefined;
    }
  | {
      error: string;
      data?: undefined;
    };

export type LamaGpuWorkerRequest = { url: string; fixedWindows: boolean } & (
  | { prepare: true }
  | { prepare?: false; rgb: Float32Array; mask: Float32Array; width: number; height: number }
);

export type LamaGpuWorkerResponse =
  | { phase: 'loading' | 'running'; warm?: boolean }
  | {
      output: Float32Array;
      warm: boolean;
      duration: number;
      error?: undefined;
    }
  | {
      error: string;
      output?: undefined;
    };
