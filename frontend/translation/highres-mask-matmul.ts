import { onnxFields, type ProtoField } from '../local-typeset/onnx-fields.js';
import { HIGHRES_MASK_SIDE } from './highres-processing.js';

const NAME = '/segmentation_head/Einsum';
const SPATIAL = '/segmentation_head/spatial_features_proj/Conv_output_0';
const QUERIES = '/segmentation_head/query_features_proj/Add_output_0';
const OUTPUT = '/segmentation_head/Einsum_output_0';
const FLAT_SHAPE = 'lz_flat_dims';
const MASK_SHAPE = 'lz_mask_dims';
const FLAT = 'lz_flat_features';
const LOGITS = 'lz_mask_logits';

function varint(input: number): number[] {
  const bytes: number[] = [];
  while (input >= 128) {
    bytes.push((input % 128) | 128);
    input = Math.floor(input / 128);
  }
  bytes.push(input);
  return bytes;
}

function message(field: number, data: ArrayLike<number>): number[] {
  return [...varint(field * 8 + 2), ...varint(data.length), ...Array.from(data)];
}

/**
 * The pinned FP32 HighRes graph ends with "bchw,bnc->bnhw". Reshape its
 * spatial features to [batch, channels, height*width], multiply by the
 * query features using WebGPU's MatMul kernel, and restore the original shape.
 */
export function useHighResMaskMatmul(buffer: ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const graph = onnxFields(bytes, 0, bytes.length).find(field => field.field === 7);
  if (!graph) throw Error('HighRes ONNX graph missing');
  const members = onnxFields(bytes, graph.start, graph.end);
  const fields = (part: ProtoField, number: number) =>
    onnxFields(bytes, part.start, part.end).filter(field => field.field === number);
  const text = (part: ProtoField | undefined) => part && decoder.decode(bytes.subarray(part.start, part.end));
  const node = members.find(field => field.field === 1 && text(fields(field, 3)[0]) === NAME);
  const equation = node && fields(node, 5)[0];
  if (!node || !equation || text(fields(node, 4)[0]) !== 'Einsum' ||
    text(fields(equation, 1)[0]) !== 'equation' || text(fields(equation, 4)[0]) !== 'bchw,bnc->bnhw' ||
    fields(node, 1).map(text).join(' ') !== SPATIAL + ' ' + QUERIES ||
    fields(node, 2).map(text).join(' ') !== OUTPUT) {
    throw Error('Unexpected HighRes mask head');
  }

  const string = (field: number, value: string) => message(field, encoder.encode(value));
  const initializer = (name: string, shape: number[]) => {
    const raw = new Uint8Array(shape.length * 8);
    const view = new DataView(raw.buffer);
    shape.forEach((value, index) => view.setBigUint64(index * 8, BigInt(value), true));
    return message(5, [8, shape.length, 16, 7, ...string(8, name), ...message(9, raw)]);
  };
  const operation = (name: string, op: string, inputs: string[], output: string) =>
    message(1, [...inputs.flatMap(input => string(1, input)), ...string(2, output), ...string(3, name), ...string(4, op)]);
  const replacement = Uint8Array.from([
    ...operation('Lilyzono/FlattenMaskFeatures', 'Reshape', [SPATIAL, FLAT_SHAPE], FLAT),
    ...operation('Lilyzono/MaskDotProducts', 'MatMul', [QUERIES, FLAT], LOGITS),
    ...operation('Lilyzono/RestoreMaskDimensions', 'Reshape', [LOGITS, MASK_SHAPE], OUTPUT),
  ]);
  const shapes = Uint8Array.from([
    ...initializer(FLAT_SHAPE, [1, 256, HIGHRES_MASK_SIDE ** 2]),
    ...initializer(MASK_SHAPE, [1, 300, HIGHRES_MASK_SIDE, HIGHRES_MASK_SIDE]),
  ]);
  const graphSize = graph.end - graph.start - (node.end - node.tag) + replacement.length + shapes.length;
  const parts = [
    bytes.subarray(0, graph.tag),
    Uint8Array.from([58, ...varint(graphSize)]),
    bytes.subarray(graph.start, node.tag),
    replacement,
    bytes.subarray(node.end, graph.end),
    shapes,
    bytes.subarray(graph.end),
  ];
  const model = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    model.set(part, offset);
    offset += part.length;
  }
  return model.buffer;
}
