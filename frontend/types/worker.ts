export interface WorkerScope<TIn, TOut> {
  readonly location: Location;
  onmessage: ((event: MessageEvent<TIn>) => void | Promise<void>) | null;
  postMessage(message: TOut, transfer?: Transferable[]): void;
}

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
