/** Copy only retained query masks. Buffer copies preserve every FP32 bit. */
export async function readSelectedMasks(device: GPUDevice, source: GPUBuffer, queries: number[], side: number): Promise<Map<number, Float32Array>> {
  const unique = [...new Set(queries)];
  const result = new Map<number, Float32Array>();
  if (!unique.length) return result;
  const bytes = side * side * 4;
  if (unique.some(q => !Number.isInteger(q) || q < 0 || (q + 1) * bytes > source.size)) throw Error('Invalid HighRes mask query');
  const staging = device.createBuffer({ size: unique.length * bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const commands = device.createCommandEncoder();
    unique.forEach((query, index) => commands.copyBufferToBuffer(source, query * bytes, staging, index * bytes, bytes));
    device.queue.submit([commands.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(staging.getMappedRange());
    unique.forEach((query, index) => result.set(query, values.slice(index * side * side, (index + 1) * side * side)));
    staging.unmap();
    return result;
  } finally { staging.destroy(); }
}
