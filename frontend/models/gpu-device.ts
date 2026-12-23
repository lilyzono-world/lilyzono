/** This Intel UHD path measured slower than 8-thread WASM on the same page.
 * Do not classify Intel Arc, unknown adapters or low-core CPUs as slow GPUs. */
export function preferParallelCpu(info: Pick<GPUAdapterInfo, 'vendor' | 'architecture'> | undefined, threads: number): boolean {
  return threads >= 8 && info?.vendor?.toLowerCase() === 'intel' && info.architecture?.toLowerCase() === 'gen-12lp';
}

export function isNvidia(info: GPUAdapterInfo | undefined): boolean {
  return /^(?:nvidia|(?:0x)?10de)$/i.test(info?.vendor ?? '') || /\bnvidia\b/i.test(info?.description ?? '');
}

/** Prefer NVIDIA from the hardware adapters WebGPU actually exposes. */
export async function preferredGpuAdapter(): Promise<GPUAdapter | null> {
  const gpu = globalThis.navigator?.gpu;
  if (!gpu) return null;
  let hardware: GPUAdapter | null = null;
  const preferences = ['high-performance', undefined, 'low-power'] as const;
  for (const powerPreference of preferences) {
    const adapter = await gpu.requestAdapter(powerPreference ? { powerPreference } : undefined).catch(() => null);
    if (!adapter || adapter.info?.isFallbackAdapter) continue;
    if (isNvidia(adapter.info)) return adapter;
    hardware ??= adapter;
  }
  return hardware;
}

export async function inferenceGpuDevice(): Promise<GPUDevice> {
  const adapter = await preferredGpuAdapter();
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error('Không có GPU phù hợp.');
  const names = [
    'maxBufferSize', 'maxStorageBufferBindingSize', 'maxComputeWorkgroupStorageSize',
    'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupsPerDimension',
    'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  ] as const;
  return adapter.requestDevice({
    requiredLimits: Object.fromEntries(names.map(name => [name, adapter.limits[name]])),
    requiredFeatures: (['shader-f16', 'subgroups'] as GPUFeatureName[]).filter(name => adapter.features.has(name)),
  });
}
