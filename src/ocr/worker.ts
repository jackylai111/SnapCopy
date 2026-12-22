import * as ort from 'onnxruntime-web/jspi';

declare const __SNAPCOPY_TARGET__: 'chrome' | 'firefox' | undefined;
import { deleteCachedModel } from '../shared/capture-db';
import type { OcrBBox, OcrLanguageId, OcrLine } from '../shared/types';
import {
  DET_CACHE_KEY,
  DET_MODEL_URL,
  fetchAssetWithCache,
  getLanguagePack,
  LEGACY_MODEL_KEYS,
  parseDictionary,
} from './models';
import {
  ctcGreedyDecode,
  decodeDbNetBoxes,
  isRtlText,
} from './postprocess';
import {
  buildRecBatches,
  chooseDetMaxSide,
  computeStripTiles,
  orderStripTilesByPriority,
  preprocessDetFromRgba,
  type RecBatch,
  type RecTaskInput,
} from './preprocess';

export type OcrBackend = 'webgpu' | 'wasm';

export type WorkerRequest =
  | { type: 'ping'; wasmBaseUrl: string }
  | {
      type: 'warmup-det';
      wasmBaseUrl: string;
    }
  | {
      type: 'warmup-rec';
      language: OcrLanguageId;
      wasmBaseUrl: string;
      preferWebGpu?: boolean;
    }
  | {
      type: 'detect';
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      language: OcrLanguageId;
      wasmBaseUrl: string;
      priorityYRange?: { y0: number; y1: number };
    }
  | {
      type: 'rec-chunk';
      chunkId: number;
      rgbaBuffer: ArrayBuffer;
      width: number;
      sliceHeight: number;
      sliceY0: number;
      boxes: OcrBBox[];
      language: OcrLanguageId;
      wasmBaseUrl: string;
      preferWebGpu?: boolean;
    };

export type WorkerResponse =
  | { type: 'pong'; backend: 'wasm'; webgpuAvailable: boolean; maxPoolCeilShape: number[] }
  | { type: 'warmed'; backend: OcrBackend }
  | { type: 'progress'; phase: string; percent: number; lines?: OcrLine[] }
  | { type: 'tile-detected'; tileIndex: number; totalTiles: number; boxes: OcrBBox[] }
  | { type: 'detected'; boxes: OcrBBox[] }
  | { type: 'chunk-progress'; chunkId: number; processed: number; lines?: OcrLine[] }
  | { type: 'chunk-done'; chunkId: number; lines: OcrLine[]; backend: OcrBackend }
  | { type: 'error'; error: string };

let detSession: ort.InferenceSession | null = null;
let recSession: ort.InferenceSession | null = null;
let recLangLoaded: OcrLanguageId | null = null;
let recModelMeta: { key: string; url: string } | null = null;
let recBackend: OcrBackend = 'wasm';
let recSupportsBatch = true;
let loadedDict: string[] = [];
let legacyPruned = false;
let webgpuCheckPromise: Promise<boolean> | null = null;
let webgpuAdapterNormalized = false;

function normalizeWindowsWebGpuAdapter(): void {
  if (webgpuAdapterNormalized) return;
  webgpuAdapterNormalized = true;

  if (typeof navigator === 'undefined' || !/Windows/i.test(navigator.userAgent)) {
    return;
  }

  const gpu = (
    navigator as Navigator & {
      gpu?: { requestAdapter?: (options?: Record<string, unknown>) => Promise<unknown> };
    }
  ).gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') return;

  const originalRequestAdapter = gpu.requestAdapter;
  const wrappedRequestAdapter = (options?: Record<string, unknown>) => {
    if (options && typeof options === 'object' && 'powerPreference' in options) {
      const cleanOptions = { ...options };
      delete cleanOptions.powerPreference;
      return originalRequestAdapter.call(gpu, cleanOptions);
    }
    return originalRequestAdapter.call(gpu, options);
  };

  try {
    gpu.requestAdapter = wrappedRequestAdapter;
  } catch {
    try {
      Object.defineProperty(gpu, 'requestAdapter', {
        value: wrappedRequestAdapter,
        configurable: true,
        writable: true,
      });
    } catch {
      // Ignore if environment prevents overriding requestAdapter
    }
  }
}

let wasmThreadsDisabled = false;

function computeOptimalWasmThreads(): number {
  if (wasmThreadsDisabled) return 1;
  const isolated = Boolean(
    (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated,
  );
  if (!isolated || typeof SharedArrayBuffer !== 'function') {
    return 1;
  }
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function configureOrt(wasmBaseUrl: string): void {
  normalizeWindowsWebGpuAdapter();
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = computeOptimalWasmThreads();
  ort.env.wasm.wasmPaths = wasmBaseUrl;
}

async function checkWebGpuAvailable(): Promise<boolean> {
  if (typeof __SNAPCOPY_TARGET__ !== 'undefined' && __SNAPCOPY_TARGET__ === 'firefox') {
    return false;
  }
  if (webgpuCheckPromise) return webgpuCheckPromise;
  webgpuCheckPromise = (async () => {
    try {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<{ info?: { isFallbackAdapter?: boolean } } | null> } }).gpu;
      if (!gpu) return false;
      const adapter = await gpu.requestAdapter();
      return Boolean(adapter) && !adapter?.info?.isFallbackAdapter;
    } catch {
      return false;
    }
  })();
  return webgpuCheckPromise;
}

async function createWasmSession(modelBuffer: ArrayBuffer): Promise<ort.InferenceSession> {
  try {
    return await ort.InferenceSession.create(new Uint8Array(modelBuffer), {
      executionProviders: ['wasm'],
      logSeverityLevel: 3,
    });
  } catch (err) {
    if ((ort.env.wasm.numThreads ?? 1) > 1) {
      wasmThreadsDisabled = true;
      ort.env.wasm.numThreads = 1;
      return ort.InferenceSession.create(new Uint8Array(modelBuffer), {
        executionProviders: ['wasm'],
        logSeverityLevel: 3,
      });
    }
    throw err;
  }
}

async function createRecSession(
  modelBuffer: ArrayBuffer,
  preferWebGpu: boolean,
): Promise<{ session: ort.InferenceSession; backend: OcrBackend }> {
  if (preferWebGpu && (await checkWebGpuAvailable())) {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(modelBuffer), {
        executionProviders: ['webgpu'],
        logSeverityLevel: 3,
      });
      return { session, backend: 'webgpu' };
    } catch {
      // Gracefully fall back to WASM when WebGPU cannot compile/execute this model
    }
  }
  const session = await createWasmSession(modelBuffer);
  return { session, backend: 'wasm' };
}

async function pruneLegacyModelsOnce(): Promise<void> {
  if (legacyPruned) return;
  legacyPruned = true;
  await Promise.allSettled(LEGACY_MODEL_KEYS.map((key) => deleteCachedModel(key)));
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Builds a minimal valid ONNX ModelProto (ir_version=8, opset=13) with a single
 * MaxPool(kernel_shape=[2,2], strides=[2,2], ceil_mode=1) node to verify WASM execution.
 */
function buildMaxPoolCeilOnnx(): Uint8Array {
  const enc = new TextEncoder();
  const varint = (n: number): number[] => {
    const out: number[] = [];
    let v = n >>> 0;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    return out;
  };
  const tag = (field: number, wire: number) => varint((field << 3) | wire);
  const fVarint = (field: number, val: number) => [...tag(field, 0), ...varint(val)];
  const fBytes = (field: number, data: number[]) => [...tag(field, 2), ...varint(data.length), ...data];
  const fStr = (field: number, s: string) => fBytes(field, Array.from(enc.encode(s)));

  const attrInts = (name: string, ints: number[]) => [
    ...fStr(1, name),
    ...ints.flatMap((v) => fVarint(8, v)),
    ...fVarint(20, 7),
  ];
  const attrInt = (name: string, val: number) => [
    ...fStr(1, name),
    ...fVarint(3, val),
    ...fVarint(20, 2),
  ];
  const valueInfo = (name: string, dims: number[]) => {
    const shape = dims.flatMap((d) => fBytes(1, fVarint(1, d)));
    const tensorType = [...fVarint(1, 1), ...fBytes(2, shape)];
    const typeProto = fBytes(1, tensorType);
    return [...fStr(1, name), ...fBytes(2, typeProto)];
  };

  const node = [
    ...fStr(1, 'X'),
    ...fStr(2, 'Y'),
    ...fStr(4, 'MaxPool'),
    ...fBytes(5, attrInts('kernel_shape', [2, 2])),
    ...fBytes(5, attrInts('strides', [2, 2])),
    ...fBytes(5, attrInt('ceil_mode', 1)),
  ];
  const graph = [
    ...fBytes(1, node),
    ...fStr(2, 'maxpool_ceil_check'),
    ...fBytes(11, valueInfo('X', [1, 1, 3, 3])),
    ...fBytes(12, valueInfo('Y', [1, 1, 2, 2])),
  ];
  const opset = fVarint(2, 13);

  return new Uint8Array([
    ...fVarint(1, 8),
    ...fBytes(7, graph),
    ...fBytes(8, opset),
  ]);
}

function postMsg(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function ensureDetReady(emitProgress = true): Promise<void> {
  if (detSession) return;

  if (emitProgress) {
    postMsg({ type: 'progress', phase: 'Loading text detector…', percent: 5 });
  }
  let lastDetReport = 0;
  const detBuf = await fetchAssetWithCache(
    DET_CACHE_KEY,
    DET_MODEL_URL,
    (loaded, total) => {
      if (!emitProgress) return;
      const now = Date.now();
      if (total > 0) {
        const pct = Math.round((loaded / total) * 100);
        if (pct === 100 || now - lastDetReport >= 120) {
          lastDetReport = now;
          postMsg({
            type: 'progress',
            phase: `First-time detector download: ${formatMb(loaded)} / ${formatMb(total)} (${pct}%) — cached offline after this`,
            percent: 5 + Math.round((loaded / total) * 15),
          });
        }
      } else if (now - lastDetReport >= 200) {
        lastDetReport = now;
        postMsg({
          type: 'progress',
          phase: `Downloading detector (${formatMb(loaded)})…`,
          percent: 12,
        });
      }
    },
    { minBytes: 4096 },
  );
  if (emitProgress) {
    postMsg({ type: 'progress', phase: 'Initializing text detector…', percent: 22 });
  }
  detSession = await createWasmSession(detBuf);
}

async function ensureRecReady(
  language: OcrLanguageId,
  emitProgress = true,
  preferWebGpu = false,
): Promise<void> {
  const pack = getLanguagePack(language);
  const recKey = pack.cacheKey;
  const recUrl = pack.recUrl;
  const dictUrl = pack.dictUrl;

  if (recSession && recLangLoaded === pack.id && recModelMeta?.key === recKey) {
    // If caller wants WebGPU and we only have WASM loaded, leave WASM if GPU unavailable;
    // otherwise switch session cleanly.
    if (!preferWebGpu || recBackend === 'webgpu' || !(await checkWebGpuAvailable())) {
      return;
    }
  }

  if (recSession) {
    await recSession.release();
    recSession = null;
  }

  let recBuf: ArrayBuffer;
  if (recModelMeta?.key === recKey && recLangLoaded === pack.id && loadedDict.length > 0) {
    recBuf = await fetchAssetWithCache(recKey, recUrl, undefined, { minBytes: 4096 });
  } else {
    if (emitProgress) {
      postMsg({ type: 'progress', phase: `Loading ${pack.label}…`, percent: 25 });
    }
    let lastRecReport = 0;
    const [downloadedRec, dictBuf] = await Promise.all([
      fetchAssetWithCache(
        recKey,
        recUrl,
        (loaded, total) => {
          if (!emitProgress) return;
          const now = Date.now();
          if (total > 0) {
            const pct = Math.round((loaded / total) * 100);
            if (pct === 100 || now - lastRecReport >= 120) {
              lastRecReport = now;
              postMsg({
                type: 'progress',
                phase: `First-time ${pack.id} model download: ${formatMb(loaded)} / ${formatMb(total)} (${pct}%) — cached offline after this`,
                percent: 25 + Math.round((loaded / total) * 27),
              });
            }
          } else if (now - lastRecReport >= 200) {
            lastRecReport = now;
            postMsg({
              type: 'progress',
              phase: `Downloading ${pack.id} model (${formatMb(loaded)})…`,
              percent: 38,
            });
          }
        },
        { minBytes: 4096 },
      ),
      fetchAssetWithCache(`dict-${pack.id}`, dictUrl, undefined, { minBytes: 16 }),
    ]);
    recBuf = downloadedRec;
    loadedDict = parseDictionary(dictBuf);
  }

  recModelMeta = { key: recKey, url: recUrl };
  if (emitProgress) {
    postMsg({ type: 'progress', phase: `Initializing ${pack.label}…`, percent: 55 });
  }
  const created = await createRecSession(recBuf, preferWebGpu);
  recSession = created.session;
  recBackend = created.backend;
  recLangLoaded = pack.id;
  recSupportsBatch = true;
}

async function runSingleRecBatch(batch: RecBatch): Promise<OcrLine[]> {
  if (!recSession) return [];
  const recInputName = recSession.inputNames[0];
  const recOutputName = recSession.outputNames[0];
  const tensor = new ort.Tensor('float32', batch.tensorData, [
    batch.batchSize,
    3,
    batch.tensorH,
    batch.tensorW,
  ]);

  let recOut: ort.InferenceSession.OnnxValueMapType | null = null;
  try {
    recOut = await recSession.run({ [recInputName]: tensor });
    const logitsTensor = recOut[recOutputName];
    const dims = logitsTensor.dims;
    const seqLen = dims[dims.length - 2] ?? 0;
    const numClasses = dims[dims.length - 1] ?? 0;
    const logits = logitsTensor.data as Float32Array;
    const stride = seqLen * numClasses;
    const lines: OcrLine[] = [];

    for (let n = 0; n < batch.batchSize; n++) {
      const item = batch.items[n];
      const { text, confidence } = ctcGreedyDecode(
        logits,
        seqLen,
        numClasses,
        loadedDict,
        n * stride,
      );
      if (text) {
        lines.push({
          text,
          confidence,
          bbox: {
            x0: item.box.x0,
            y0: item.box.y0 + item.y0Offset,
            x1: item.box.x1,
            y1: item.box.y1 + item.y0Offset,
          },
          isRtl: isRtlText(text),
          isVertical: item.isVertical,
        });
      }
    }
    return lines;
  } finally {
    tensor.dispose();
    recOut?.[recOutputName]?.dispose();
  }
}

async function recognizeTaskList(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  tasks: readonly RecTaskInput[],
  globalYOffset: number,
  onBatchDone?: (processed: number, lines: OcrLine[]) => void,
): Promise<OcrLine[]> {
  if (tasks.length === 0) return [];

  const maxBatch = recSupportsBatch ? 4 : 1;
  let batches = buildRecBatches(rgba, imgW, imgH, tasks, {
    maxBatchSize: maxBatch,
    quantizeWidth: recBackend === 'webgpu',
  });
  const results: OcrLine[] = [];
  let processed = 0;

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batch = batches[bIdx];
    let batchLines: OcrLine[];
    try {
      batchLines = await runSingleRecBatch(batch);
    } catch (err) {
      if (recBackend === 'webgpu' && recModelMeta) {
        await recSession?.release();
        const fallbackBuf = await fetchAssetWithCache(
          recModelMeta.key,
          recModelMeta.url,
          undefined,
          { minBytes: 4096 },
        );
        recSession = await createWasmSession(fallbackBuf);
        recBackend = 'wasm';

        const remainingTasks: RecTaskInput[] = [];
        for (let r = bIdx; r < batches.length; r++) {
          for (const item of batches[r].items) {
            remainingTasks.push({ y0Offset: item.y0Offset, box: item.box });
          }
        }
        batches = buildRecBatches(rgba, imgW, imgH, remainingTasks, {
          maxBatchSize: recSupportsBatch ? 4 : 1,
          quantizeWidth: false,
        });
        bIdx = -1;
        continue;
      }

      if (batch.batchSize <= 1) throw err;
      recSupportsBatch = false;
      batchLines = [];
      const fallbackTasks: RecTaskInput[] = batch.items.map((item) => ({
        y0Offset: item.y0Offset,
        box: item.box,
      }));
      const singleBatches = buildRecBatches(rgba, imgW, imgH, fallbackTasks, {
        maxBatchSize: 1,
        quantizeWidth: false,
      });
      for (const single of singleBatches) {
        batchLines.push(...(await runSingleRecBatch(single)));
      }
    }

    for (const line of batchLines) {
      if (globalYOffset !== 0) {
        line.bbox.y0 += globalYOffset;
        line.bbox.y1 += globalYOffset;
      }
      results.push(line);
    }

    processed += batch.batchSize;
    onBatchDone?.(processed, results);
  }

  return results;
}

async function detectAllBoxes(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  emitProgress: boolean,
  priorityYRange?: { y0: number; y1: number },
): Promise<OcrBBox[]> {
  if (!detSession) return [];
  const detInputName = detSession.inputNames[0];
  const detOutputName = detSession.outputNames[0];
  const tiles = orderStripTilesByPriority(computeStripTiles(height), priorityYRange);
  const rawBoxes: OcrBBox[] = [];

  for (let t = 0; t < tiles.length; t++) {
    const tile = tiles[t];
    if (emitProgress) {
      postMsg({
        type: 'progress',
        phase: `Detecting text regions (${t + 1}/${tiles.length})…`,
        percent: Math.min(59, 57 + Math.round((t / tiles.length) * 3)),
      });
    }

    const tileH = tile.y1 - tile.y0;
    const tileRgba = rgba.subarray(tile.y0 * width * 4, tile.y1 * width * 4);
    const maxSide = chooseDetMaxSide(width, tileH);
    const detPrep = preprocessDetFromRgba(tileRgba, width, tileH, maxSide);
    const detTensor = new ort.Tensor('float32', detPrep.tensorData, [
      1,
      3,
      detPrep.tensorH,
      detPrep.tensorW,
    ]);

    let detOut: ort.InferenceSession.OnnxValueMapType | null = null;
    try {
      detOut = await detSession.run({ [detInputName]: detTensor });
      const probTensor = detOut[detOutputName];
      const mapH = probTensor.dims[2] ?? detPrep.tensorH;
      const mapW = probTensor.dims[3] ?? detPrep.tensorW;
      const boxes = decodeDbNetBoxes(
        probTensor.data as Float32Array,
        mapW,
        mapH,
        mapW / width,
        mapH / tileH,
        width,
        tileH,
      );
      const tileBoxes: OcrBBox[] = boxes.map((b) => ({
        x0: b.x0,
        y0: b.y0 + tile.y0,
        x1: b.x1,
        y1: b.y1 + tile.y0,
      }));
      for (const b of tileBoxes) {
        rawBoxes.push(b);
      }
      if (emitProgress) {
        postMsg({
          type: 'tile-detected',
          tileIndex: t,
          totalTiles: tiles.length,
          boxes: tileBoxes,
        });
      }
    } finally {
      detTensor.dispose();
      detOut?.[detOutputName]?.dispose();
    }
  }

  return rawBoxes;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  if (req.type === 'ping') {
    let session: ort.InferenceSession | null = null;
    let input: ort.Tensor | null = null;
    let outputs: Record<string, ort.Tensor> | null = null;
    try {
      configureOrt(req.wasmBaseUrl);
      session = await ort.InferenceSession.create(buildMaxPoolCeilOnnx(), {
        executionProviders: ['wasm'],
        logSeverityLevel: 3,
      });
      input = new ort.Tensor('float32', new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), [1, 1, 3, 3]);
      outputs = await session.run({ X: input });
      postMsg({
        type: 'pong',
        backend: 'wasm',
        webgpuAvailable: await checkWebGpuAvailable(),
        maxPoolCeilShape: [...outputs.Y.dims],
      });
    } catch (err) {
      postMsg({
        type: 'error',
        error: err instanceof Error ? err.message : typeof err === 'string' ? err : 'Failed to initialize ONNX Runtime',
      });
    } finally {
      input?.dispose();
      outputs?.Y?.dispose();
      await session?.release();
    }
    return;
  }

  try {
    configureOrt(req.wasmBaseUrl);
    void pruneLegacyModelsOnce();

    if (req.type === 'warmup-det') {
      await ensureDetReady(false);
      postMsg({ type: 'warmed', backend: 'wasm' });
      return;
    }

    if (req.type === 'warmup-rec') {
      await ensureRecReady(req.language, false, Boolean(req.preferWebGpu));
      postMsg({ type: 'warmed', backend: recBackend });
      return;
    }

    if (req.type === 'detect') {
      await ensureDetReady(true);
      const rgba = new Uint8ClampedArray(req.rgbaBuffer);
      const boxes = await detectAllBoxes(rgba, req.width, req.height, true, req.priorityYRange);
      postMsg({ type: 'detected', boxes });
      return;
    }

    if (req.type === 'rec-chunk') {
      await ensureRecReady(req.language, false, Boolean(req.preferWebGpu));
      const rgba = new Uint8ClampedArray(req.rgbaBuffer);
      const tasks: RecTaskInput[] = req.boxes.map((box) => ({
        y0Offset: 0,
        box: {
          x0: box.x0,
          y0: box.y0 - req.sliceY0,
          x1: box.x1,
          y1: box.y1 - req.sliceY0,
        },
      }));
      const lines = await recognizeTaskList(
        rgba,
        req.width,
        req.sliceHeight,
        tasks,
        req.sliceY0,
        (processed, partial) => {
          postMsg({
            type: 'chunk-progress',
            chunkId: req.chunkId,
            processed,
            lines: [...partial],
          });
        },
      );
      postMsg({ type: 'chunk-done', chunkId: req.chunkId, lines, backend: recBackend });
      return;
    }
  } catch (err) {
    const message = err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'OCR inference failed';
    postMsg({
      type: 'error',
      error: message,
    });
  }
};
