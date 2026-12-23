import { onnxFields, type ProtoField } from '../models/onnx-fields.js';
/** The only LaMa graph the GPU worker will load, whatever a request says. */
export const MODEL_URL = 'https://huggingface.co/mayocream/lama-manga-onnx/resolve/b55497aadbfcb9740e1ed16f008268d71b4f3f79/lama-manga.onnx';

// Read only the input/output declarations in the pinned ONNX graph. The
// convolutions and Fourier operations already derive their spatial sizes
// from the supplied tensors. Each edit below keeps the protobuf byte length.
export function allowLamaWindows(buffer: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(buffer);
  const members = (part: { start: number; end: number }, field: number): ProtoField[] =>
    onnxFields(bytes, part.start, part.end).filter(p => p.field === field);
  const graph = members({ start: 0, end: bytes.length }, 7)[0];
  const inputs = members(graph, 11);
  const outputs = members(graph, 12);
  if (inputs.length !== 2 || outputs.length !== 1) throw new Error('Unexpected LaMa input/output');
  const dims = (value: ProtoField): ProtoField[] => {
    const type = members(value, 2)[0];
    const tensor = members(type, 1)[0];
    return members(members(tensor, 2)[0], 1);
  };
  const edits: Array<[number, ArrayLike<number>]> = [];
  for (const input of inputs) {
    const axes = dims(input);
    if (axes.length !== 4) throw new Error('Unexpected LaMa input rank');
    for (const [offset, axis] of axes.slice(2).entries()) {
      if (axis.end - axis.start !== 3 || bytes[axis.start] !== 8 ||
        bytes[axis.start + 1] !== 128 || bytes[axis.start + 2] !== 4) {
        throw new Error('Unexpected LaMa input dimensions');
      }
      edits.push([axis.start, [18, 1, offset ? 87 : 72]]);
    }
  }
  // The published export reuses the batch name on the output height.
  const outputHeight = dims(outputs[0])[2];
  const original = bytes.subarray(outputHeight.start, outputHeight.end);
  const decoder = new TextDecoder();
  if (original.length !== 7 || original[0] !== 18 || original[1] !== 5 ||
      decoder.decode(original.subarray(2)) !== 'batch') throw new Error('Unexpected LaMa output dimensions');
  edits.push([outputHeight.start + 2, new TextEncoder().encode('img_h')]);
  for (const [start, value] of edits) bytes.set(value, start);
  return buffer;
}
