declare global {
  interface DetectedText {
    rawValue: string;
    boundingBox: DOMRectReadOnly;
    cornerPoints?: ReadonlyArray<{ x: number; y: number }>;
  }

  interface TextDetector {
    detect(image: ImageBitmapSource): Promise<DetectedText[]>;
  }

  var TextDetector: (new () => TextDetector) | undefined;
  var __HASH_KOHARU_WASM__: string | undefined;
  var __HASH_READER_WASM__: string | undefined;
  var __HASH_JA_EN_WORKER__: string | undefined;
  var __HASH_LAMA_GPU_WORKER__: string | undefined;
  var __HASH_KOHARU_LAYOUT_WORKER__: string | undefined;
  var __HASH_GLYPH_GPU_WORKER__: string | undefined;
  var __HASH_SCENE_GPU_WORKER__: string | undefined;
  var __HASH_RESTORE_WORKER__: string | undefined;

  interface Navigator {
    readonly deviceMemory?: number;
  }

  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }

  interface RequestInit {
    targetAddressSpace?: string;
  }

  interface BergamotModelFiles {
    model: [string, string, number];
    shortlist: [string, string, number];
    vocab: [string, string, number];
  }

  interface BergamotModelEntry {
    from: string;
    to: string;
    folder: string;
    files: BergamotModelFiles;
  }

  interface BergamotTranslatorBackingOptions {
    pivotLanguage?: string;
    registryUrl?: string;
    downloadTimeout?: number;
  }

  type BergamotTranslatorBackingCtor = new (options?: BergamotTranslatorBackingOptions) => {
    fetch(url: string, checksum: string, size: number): Promise<ArrayBuffer>;
  };

  interface BergamotBatchTranslator {
    translate(request: {
      from: string;
      to: string;
      text: string;
      html?: boolean;
    }): Promise<{ target: { text: string } }>;
    delete(): void;
  }

  type BergamotBatchTranslatorCtor = new (
    options: { workers: number; batchSize: number },
    backing: unknown,
  ) => BergamotBatchTranslator;

  interface BergamotRuntimeModule {
    BatchTranslator: BergamotBatchTranslatorCtor;
    TranslatorBacking: BergamotTranslatorBackingCtor;
  }
}

export {};
