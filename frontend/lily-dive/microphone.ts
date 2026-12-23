/** Runs in the audio thread and hands the microphone's samples to voice.ts. */
declare abstract class AudioWorkletProcessor { readonly port: MessagePort; }
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor & {
  process(inputs: Float32Array[][]): boolean;
}): void;

registerProcessor('microphone', class extends AudioWorkletProcessor {
  process([input]: Float32Array[][]): boolean {
    // The buffer is used again for the next samples.
    if (input?.[0]) this.port.postMessage(input[0].slice());
    return true;
  }
});
