export interface ProtoField {
  tag: number;
  field: number;
  start: number;
  end: number;
}

export function onnxFields(bytes: Uint8Array, first: number, last: number): ProtoField[] {
  const entries: ProtoField[] = [];
  let cursor = first;
  const integer = (): number => {
    let result = 0, factor = 1;
    while (cursor < last && factor <= 2 ** 49) {
      const byte = bytes[cursor++];
      result += (byte & 127) * factor;
      if (byte < 128) return result;
      factor *= 128;
    }
    throw new Error('Invalid ONNX field');
  };
  while (cursor < last) {
    const offset = cursor;
    const tag = integer();
    const wire = tag % 8;
    const field = Math.floor(tag / 8);
    if (wire === 0) { integer(); continue; }
    if (wire === 1 || wire === 5) { cursor += wire === 1 ? 8 : 4; continue; }
    if (wire !== 2) throw new Error('Unsupported ONNX field');
    const count = integer();
    const start = cursor;
    cursor += count;
    if (cursor > last) throw new Error('Truncated ONNX model');
    entries.push({ field, tag: offset, start, end: cursor });
  }
  return entries;
}
