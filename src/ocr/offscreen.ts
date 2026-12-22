import { getCapture } from '../shared/capture-db';
import type { OcrBBox, OcrLanguageId, OcrLine } from '../shared/types';
import { dedupeOverlappingLines } from './postprocess';
import type { OcrBackend, WorkerRequest, WorkerResponse } from './worker';

export const OCR_BROADCAST_CHANNEL = 'snapcopy-ocr';
const IDLE_OFFSCREEN_TTL_MS = 180_000;

export type OffscreenOcrRequest =
  | {
      type: 'run';
      jobId: string;
      captureId?: string;
      blob?: Blob;
      language: OcrLanguageId;
      priorityYRange?: { y0: number; y1: number };
    }
  | { type: 'cancel'; jobId: string }
  | { type: 'clear-models' };

export type OffscreenOcrEvent =
  | { type: 'progress'; jobId: string; phase: string; percent: number; lines?: OcrLine[] }
  | {
      type: 'done';
      jobId: string;
      lines: OcrLine[];
      backend: OcrBackend;
      elapsedMs: number;
    }
  | { type: 'cancelled'; jobId: string }
  | { type: 'error'; jobId: string; error: string };

const channel = new BroadcastChannel(OCR_BROADCAST_CHANNEL);

let workerPool: Worker[] = [];
let webgpuWorker: Worker | null = null;
let detWarmed = false;
let webgpuWarmLang: OcrLanguageId | null = null;
let webgpuSupported: boolean | null = null;
let activeJobId: string | null = null;
let activeCancel: (() => void) | null = null;
let idleCloseTimer: number | null = null;

function clearIdleCloseTimer(): void {
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
}

function scheduleIdleClose(): void {
  clearIdleCloseTimer();
  idleCloseTimer = window.setTimeout(() => {
    idleCloseTimer = null;
    if (!activeJobId) {
      terminateAllWorkers();
      window.close();
    }
  }, IDLE_OFFSCREEN_TTL_MS);
}

function getPoolWorker(index: number): Worker {
  while (workerPool.length <= index) {
    workerPool.push(new Worker(chrome.runtime.getURL('ocr/worker.js'), { type: 'module' }));
  }
  return workerPool[index];
}

function getWebGpuWorker(): Worker {
  if (!webgpuWorker) {
    webgpuWorker = new Worker(chrome.runtime.getURL('ocr/worker.js'), { type: 'module' });
  }
  return webgpuWorker;
}

function terminateAllWorkers(): void {
  for (const w of workerPool) {
    w.terminate();
  }
  workerPool = [];
  if (webgpuWorker) {
    webgpuWorker.terminate();
    webgpuWorker = null;
  }
  detWarmed = false;
  webgpuWarmLang = null;
}

async function detectWebGpuSupport(): Promise<boolean> {
  if (webgpuSupported !== null) return webgpuSupported;
  try {
    const gpu = (
      navigator as Navigator & {
        gpu?: { requestAdapter: () => Promise<{ info?: { isFallbackAdapter?: boolean } } | null> };
      }
    ).gpu;
    if (!gpu) {
      webgpuSupported = false;
      return false;
    }
    const adapter = await gpu.requestAdapter();
    webgpuSupported = Boolean(adapter) && !adapter?.info?.isFallbackAdapter;
  } catch {
    webgpuSupported = false;
  }
  return webgpuSupported;
}

function getOptimalPoolSize(): number {
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function emitEvent(event: OffscreenOcrEvent): void {
  channel.postMessage(event);
}

async function decodeRgba(blob: Blob): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create 2D canvas context');
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      rgba: new Uint8ClampedArray(imgData.data.buffer),
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

function warmDet(wasmBaseUrl: string): Promise<void> {
  if (detWarmed) return Promise.resolve();
  const worker = getPoolWorker(0);
  return new Promise((resolve) => {
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      if (ev.data.type === 'warmed') {
        detWarmed = true;
        resolve();
      } else if (ev.data.type === 'error') {
        resolve();
      }
    };
    worker.onerror = () => {
      resolve();
    };
    worker.postMessage({ type: 'warmup-det', wasmBaseUrl } satisfies WorkerRequest);
  });
}

function warmRecWebGpu(language: OcrLanguageId, wasmBaseUrl: string): Promise<OcrBackend> {
  if (webgpuWarmLang === language && webgpuWorker) {
    return Promise.resolve('webgpu');
  }
  const worker = getWebGpuWorker();
  return new Promise<OcrBackend>((resolve) => {
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      if (ev.data.type === 'warmed') {
        webgpuWarmLang = ev.data.backend === 'webgpu' ? language : null;
        resolve(ev.data.backend);
      } else if (ev.data.type === 'error') {
        webgpuWarmLang = null;
        resolve('wasm');
      }
    };
    worker.onerror = () => {
      webgpuWorker = null;
      webgpuWarmLang = null;
      resolve('wasm');
    };
    worker.postMessage({
      type: 'warmup-rec',
      language,
      wasmBaseUrl,
      preferWebGpu: true,
    } satisfies WorkerRequest);
  });
}

async function prewarm(language: OcrLanguageId): Promise<void> {
  if (activeJobId) return;
  scheduleIdleClose();
  const wasmBaseUrl = chrome.runtime.getURL('ocr/');
  const hasWebGpu = await detectWebGpuSupport();
  const tasks: Promise<unknown>[] = [warmDet(wasmBaseUrl)];
  if (hasWebGpu) {
    tasks.push(warmRecWebGpu(language, wasmBaseUrl));
  }
  await Promise.allSettled(tasks);
}

async function runSingleWorkerRec(
  worker: Worker,
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  boxes: OcrBBox[],
  language: OcrLanguageId,
  wasmBaseUrl: string,
  preferWebGpu: boolean,
  onProgress: (done: number, lines?: OcrLine[]) => void,
  onCancelHook: (rejectFn: (err: Error) => void) => void,
): Promise<{ lines: OcrLine[]; backend: OcrBackend }> {
  if (boxes.length === 0) {
    return { lines: [], backend: preferWebGpu ? 'webgpu' : 'wasm' };
  }

  let minY = imgH;
  let maxY = 0;
  for (const b of boxes) {
    if (b.y0 < minY) minY = b.y0;
    if (b.y1 > maxY) maxY = b.y1;
  }
  const sliceY0 = Math.max(0, Math.floor(minY) - 2);
  const sliceY1 = Math.min(imgH, Math.ceil(maxY) + 2);
  const sliceHeight = Math.max(1, sliceY1 - sliceY0);
  const sliceBuffer = rgba.slice(sliceY0 * imgW * 4, sliceY1 * imgW * 4).buffer;

  return new Promise<{ lines: OcrLine[]; backend: OcrBackend }>((resolve, reject) => {
    onCancelHook(reject);
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'chunk-progress') {
        onProgress(msg.processed, msg.lines);
      } else if (msg.type === 'chunk-done') {
        if (msg.backend === 'webgpu') {
          webgpuWarmLang = language;
        }
        resolve({ lines: msg.lines, backend: msg.backend });
      } else if (msg.type === 'error') {
        reject(new Error(msg.error));
      }
    };
    worker.onerror = (err) => {
      terminateAllWorkers();
      reject(new Error(err.message || 'OCR Worker crashed'));
    };
    worker.onmessageerror = () => {
      terminateAllWorkers();
      reject(new Error('OCR Worker message error'));
    };
    worker.postMessage(
      {
        type: 'rec-chunk',
        chunkId: 0,
        rgbaBuffer: sliceBuffer,
        width: imgW,
        sliceHeight,
        sliceY0,
        boxes,
        language,
        wasmBaseUrl,
        preferWebGpu,
      } satisfies WorkerRequest,
      [sliceBuffer],
    );
  });
}

async function runParallelWasmRec(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  boxes: OcrBBox[],
  language: OcrLanguageId,
  wasmBaseUrl: string,
  onProgress: (done: number, lines: OcrLine[]) => void,
  onCancelHook: (rejectFn: (err: Error) => void) => void,
): Promise<{ lines: OcrLine[]; backend: OcrBackend }> {
  if (boxes.length === 0) return { lines: [], backend: 'wasm' };

  const poolCap = getOptimalPoolSize();
  const activeCount = boxes.length <= 6 ? 1 : Math.min(poolCap, Math.ceil(boxes.length / 4));
  const indexed = boxes.map((box) => ({
    box,
    normW: (box.x1 - box.x0) / Math.max(1, box.y1 - box.y0),
  }));
  indexed.sort((a, b) => a.normW - b.normW);

  const buckets: OcrBBox[][] = Array.from({ length: activeCount }, () => []);
  for (let i = 0; i < indexed.length; i++) {
    buckets[i % activeCount].push(indexed[i].box);
  }

  const chunkProcessed = new Array<number>(activeCount).fill(0);
  const chunkLines: OcrLine[][] = Array.from({ length: activeCount }, () => []);

  await new Promise<void>((resolve, reject) => {
    onCancelHook(reject);
    let completed = 0;
    let settled = false;

    for (let wIdx = 0; wIdx < activeCount; wIdx++) {
      const workerBoxes = buckets[wIdx];
      if (workerBoxes.length === 0) {
        completed += 1;
        if (completed === activeCount && !settled) {
          settled = true;
          resolve();
        }
        continue;
      }

      let minY = imgH;
      let maxY = 0;
      for (const b of workerBoxes) {
        if (b.y0 < minY) minY = b.y0;
        if (b.y1 > maxY) maxY = b.y1;
      }
      const sliceY0 = Math.max(0, Math.floor(minY) - 2);
      const sliceY1 = Math.min(imgH, Math.ceil(maxY) + 2);
      const sliceHeight = Math.max(1, sliceY1 - sliceY0);
      const sliceBuffer = rgba.slice(sliceY0 * imgW * 4, sliceY1 * imgW * 4).buffer;

      const worker = getPoolWorker(wIdx);
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        if (settled) return;
        const msg = ev.data;
        if (msg.type === 'chunk-progress') {
          chunkProcessed[msg.chunkId] = msg.processed;
          if (msg.lines) chunkLines[msg.chunkId] = msg.lines;
          const totalDone = chunkProcessed.reduce((a, b) => a + b, 0);
          onProgress(totalDone, chunkLines.flat());
        } else if (msg.type === 'chunk-done') {
          chunkProcessed[msg.chunkId] = workerBoxes.length;
          chunkLines[msg.chunkId] = msg.lines;
          completed += 1;
          const totalDone = chunkProcessed.reduce((a, b) => a + b, 0);
          onProgress(totalDone, chunkLines.flat());
          if (completed === activeCount) {
            settled = true;
            resolve();
          }
        } else if (msg.type === 'error') {
          settled = true;
          reject(new Error(msg.error));
        }
      };
      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        terminateAllWorkers();
        reject(new Error(err.message || 'OCR Worker crashed'));
      };
      worker.onmessageerror = () => {
        if (settled) return;
        settled = true;
        terminateAllWorkers();
        reject(new Error('OCR Worker message error'));
      };
      worker.postMessage(
        {
          type: 'rec-chunk',
          chunkId: wIdx,
          rgbaBuffer: sliceBuffer,
          width: imgW,
          sliceHeight,
          sliceY0,
          boxes: workerBoxes,
          language,
          wasmBaseUrl,
          preferWebGpu: false,
        } satisfies WorkerRequest,
        [sliceBuffer],
      );
    }
  });

  return { lines: dedupeOverlappingLines(chunkLines.flat()), backend: 'wasm' };
}

async function handleRunJob(req: Extract<OffscreenOcrRequest, { type: 'run' }>): Promise<void> {
  if (activeCancel) {
    activeCancel();
  }

  clearIdleCloseTimer();
  activeJobId = req.jobId;
  let cancelled = false;
  const rejecters = new Set<(err: Error) => void>();

  const registerCancel = (rej: (err: Error) => void) => {
    rejecters.add(rej);
  };

  activeCancel = () => {
    cancelled = true;
    terminateAllWorkers();
    for (const rej of rejecters) {
      rej(new Error('OCR cancelled.'));
    }
    rejecters.clear();
  };

  const startedAt = performance.now();

  try {
    emitEvent({
      type: 'progress',
      jobId: req.jobId,
      phase: 'Preparing screenshot…',
      percent: 4,
    });

    let blob: Blob | null = req.blob ?? null;
    if (!blob && req.captureId) {
      const record = await getCapture(req.captureId);
      blob = record?.blob ?? null;
    }
    if (!blob) {
      throw new Error('Capture image not found for OCR.');
    }

    const { rgba, width, height } = await decodeRgba(blob);
    if (cancelled) return;

    const wasmBaseUrl = chrome.runtime.getURL('ocr/');
    const hasWebGpu = await detectWebGpuSupport();
    const warmupPromise = hasWebGpu ? warmRecWebGpu(req.language, wasmBaseUrl) : null;

    // Multi-strip pipelining: kick off recognition on each detected strip while detection continues
    const primary = getPoolWorker(0);
    let recQueue: Promise<void> = Promise.resolve();
    let totalDetected = 0;
    let totalTiles = 1;
    let pipelinedMode = false;
    let pipelinedLines: OcrLine[] = [];
    let finalBackend: OcrBackend = hasWebGpu ? 'webgpu' : 'wasm';
    let lastStreamAt = 0;

    const maybeStream = (lines: OcrLine[], phase: string, percent: number, force = false) => {
      const now = performance.now();
      if (force || now - lastStreamAt >= 180) {
        lastStreamAt = now;
        emitEvent({
          type: 'progress',
          jobId: req.jobId,
          phase,
          percent,
          lines: dedupeOverlappingLines(lines),
        });
      }
    };

    const enqueueStripRec = (tileBoxes: OcrBBox[], tileIndex: number, tileTotal: number) => {
      if (tileBoxes.length === 0) return;
      recQueue = recQueue.then(async () => {
        if (cancelled) return;
        const warmed = warmupPromise ? await warmupPromise : 'wasm';
        const useGpu = warmed === 'webgpu';
        const baseLines = [...pipelinedLines];
        const res = useGpu
          ? await runSingleWorkerRec(
              getWebGpuWorker(),
              rgba,
              width,
              height,
              tileBoxes,
              req.language,
              wasmBaseUrl,
              true,
              (done, partial) => {
                const pct = Math.min(
                  98,
                  40 + Math.round(((tileIndex + done / tileBoxes.length) / tileTotal) * 58),
                );
                if (partial) {
                  maybeStream(
                    [...baseLines, ...partial],
                    `Recognizing strip ${tileIndex + 1}/${tileTotal}…`,
                    pct,
                  );
                }
              },
              registerCancel,
            )
          : await runSingleWorkerRec(
              getPoolWorker(1),
              rgba,
              width,
              height,
              tileBoxes,
              req.language,
              wasmBaseUrl,
              false,
              (done, partial) => {
                const pct = Math.min(
                  98,
                  40 + Math.round(((tileIndex + done / tileBoxes.length) / tileTotal) * 58),
                );
                if (partial) {
                  maybeStream(
                    [...baseLines, ...partial],
                    `Recognizing strip ${tileIndex + 1}/${tileTotal}…`,
                    pct,
                  );
                }
              },
              registerCancel,
            );
        finalBackend = res.backend;
        pipelinedLines = dedupeOverlappingLines([...pipelinedLines, ...res.lines]);
        const pct = Math.min(98, 40 + Math.round(((tileIndex + 1) / tileTotal) * 58));
        maybeStream(
          pipelinedLines,
          `Recognized strip ${tileIndex + 1}/${tileTotal} (${pipelinedLines.length} lines)…`,
          pct,
          true,
        );
      });
    };

    const detCopy = rgba.slice().buffer;
    const boxes = await new Promise<OcrBBox[]>((resolve, reject) => {
      registerCancel(reject);
      primary.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'progress') {
          if (!pipelinedMode) {
            emitEvent({
              type: 'progress',
              jobId: req.jobId,
              phase: msg.phase,
              percent: msg.percent,
            });
          }
        } else if (msg.type === 'tile-detected') {
          detWarmed = true;
          totalTiles = msg.totalTiles;
          totalDetected += msg.boxes.length;
          if (msg.totalTiles > 1) {
            pipelinedMode = true;
            enqueueStripRec(msg.boxes, msg.tileIndex, msg.totalTiles);
          }
        } else if (msg.type === 'detected') {
          detWarmed = true;
          resolve(msg.boxes);
        } else if (msg.type === 'error') {
          reject(new Error(msg.error));
        }
      };
      primary.onerror = (err) => {
        terminateAllWorkers();
        reject(new Error(err.message || 'OCR Worker crashed'));
      };
      primary.onmessageerror = () => {
        terminateAllWorkers();
        reject(new Error('OCR Worker message error'));
      };
      primary.postMessage(
        {
          type: 'detect',
          rgbaBuffer: detCopy,
          width,
          height,
          language: req.language,
          wasmBaseUrl,
          priorityYRange: req.priorityYRange,
        } satisfies WorkerRequest,
        [detCopy],
      );
    });

    if (cancelled) return;

    if (pipelinedMode && totalTiles > 1) {
      await recQueue;
      if (cancelled) return;
      emitEvent({
        type: 'done',
        jobId: req.jobId,
        lines: pipelinedLines,
        backend: finalBackend,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      return;
    }

    if (boxes.length === 0 && totalDetected === 0) {
      emitEvent({
        type: 'done',
        jobId: req.jobId,
        lines: [],
        backend: hasWebGpu && webgpuWarmLang === req.language ? 'webgpu' : 'wasm',
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      return;
    }

    // Partition single-strip boxes into viewport-first Phase 1 + off-screen Phase 2
    let priorityBoxes = boxes;
    let deferredBoxes: OcrBBox[] = [];
    if (req.priorityYRange) {
      const vis: OcrBBox[] = [];
      const off: OcrBBox[] = [];
      for (const box of boxes) {
        if (box.y1 >= req.priorityYRange.y0 && box.y0 <= req.priorityYRange.y1) {
          vis.push(box);
        } else {
          off.push(box);
        }
      }
      if (vis.length > 0 && off.length > 0) {
        priorityBoxes = vis;
        deferredBoxes = off;
      }
    }

    let useWebGpu = false;
    if (hasWebGpu && (webgpuWarmLang === req.language || boxes.length > 10)) {
      const warmed = warmupPromise ? await warmupPromise : 'wasm';
      useWebGpu = warmed === 'webgpu';
    }
    if (cancelled) return;

    const runPhase = (
      targetBoxes: OcrBBox[],
      baseLines: OcrLine[],
      prefix: string,
      pctStart: number,
      pctSpan: number,
    ) => {
      if (useWebGpu) {
        return runSingleWorkerRec(
          getWebGpuWorker(),
          rgba,
          width,
          height,
          targetBoxes,
          req.language,
          wasmBaseUrl,
          true,
          (done, partial) => {
            const pct = Math.min(99, pctStart + Math.round((done / targetBoxes.length) * pctSpan));
            maybeStream(
              partial ? [...baseLines, ...partial] : baseLines,
              `${prefix} (${done}/${targetBoxes.length})…`,
              pct,
            );
          },
          registerCancel,
        );
      }
      return runParallelWasmRec(
        rgba,
        width,
        height,
        targetBoxes,
        req.language,
        wasmBaseUrl,
        (done, partial) => {
          const pct = Math.min(99, pctStart + Math.round((done / targetBoxes.length) * pctSpan));
          maybeStream([...baseLines, ...partial], `${prefix} (${done}/${targetBoxes.length})…`, pct);
        },
        registerCancel,
      );
    };

    const p1Span = deferredBoxes.length > 0
      ? Math.max(10, Math.round((priorityBoxes.length / boxes.length) * 39))
      : 39;

    emitEvent({
      type: 'progress',
      jobId: req.jobId,
      phase: `Recognizing text (0/${priorityBoxes.length})…`,
      percent: 60,
    });

    const p1 = await runPhase(priorityBoxes, [], 'Recognizing text', 60, p1Span);
    if (cancelled) return;

    let merged = dedupeOverlappingLines(p1.lines);
    finalBackend = p1.backend;

    if (deferredBoxes.length > 0) {
      emitEvent({
        type: 'progress',
        jobId: req.jobId,
        phase: `Viewport ready — recognizing ${deferredBoxes.length} off-screen blocks…`,
        percent: 60 + p1Span,
        lines: merged,
      });
      const p2 = await runPhase(
        deferredBoxes,
        merged,
        'Recognizing off-screen text',
        60 + p1Span,
        Math.max(1, 39 - p1Span),
      );
      if (cancelled) return;
      finalBackend = p2.backend;
      merged = dedupeOverlappingLines([...merged, ...p2.lines]);
    }

    emitEvent({
      type: 'done',
      jobId: req.jobId,
      lines: merged,
      backend: finalBackend,
      elapsedMs: Math.round(performance.now() - startedAt),
    });
  } catch (err) {
    if (cancelled) {
      emitEvent({ type: 'cancelled', jobId: req.jobId });
    } else {
      emitEvent({
        type: 'error',
        jobId: req.jobId,
        error: err instanceof Error ? err.message : 'OCR failed',
      });
    }
  } finally {
    if (activeJobId === req.jobId) {
      activeJobId = null;
      activeCancel = null;
    }
    scheduleIdleClose();
  }
}

channel.onmessage = (ev: MessageEvent<OffscreenOcrRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'run') {
    void handleRunJob(msg);
  } else if (msg.type === 'cancel') {
    if (activeJobId === msg.jobId) {
      activeCancel?.();
    }
  } else if (msg.type === 'clear-models') {
    if (activeCancel) {
      activeCancel();
    }
    terminateAllWorkers();
    scheduleIdleClose();
  }
};

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  const data = msg as { type?: string; language?: OcrLanguageId };
  if (data.type === 'OCR_OFFSCREEN_PING') {
    scheduleIdleClose();
    sendResponse({ ok: true });
    return false;
  }
  if (data.type === 'OCR_OFFSCREEN_PREWARM') {
    if (data.language) {
      void prewarm(data.language);
    }
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

scheduleIdleClose();
