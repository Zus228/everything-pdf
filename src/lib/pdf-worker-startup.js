const READY = 'everything-pdf:worker-ready';
const FAILED = 'everything-pdf:worker-failed';

/** A bounded wait, also used for PDF.js's own module/fake-worker fallback. */
export function withWorkerTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * A classic blob bootstrap works in opaque-origin frames where module workers
 * are unavailable. It imports one self-contained IIFE from the protected URL.
 * Resolve only after that script has installed PDF.js's message handlers.
 */
export function startClassicPdfWorker(scriptUrl, { timeoutMs = 12000, runtime = globalThis } = {}) {
  return new Promise((resolve, reject) => {
    let worker, blobUrl, timer;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      worker?.removeEventListener('message', onMessage);
      worker?.removeEventListener('error', onError);
      worker?.removeEventListener('messageerror', onError);
      if (blobUrl) runtime.URL.revokeObjectURL(blobUrl);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) { worker?.terminate(); reject(error); }
      else resolve(worker);
    };
    const onMessage = (event) => {
      if (event.data?.type === READY) finish();
      else if (event.data?.type === FAILED) finish(new Error('The PDF worker script could not start.'));
    };
    const onError = () => finish(new Error('This browser could not start the PDF worker.'));
    try {
      if (typeof runtime.Worker !== 'function') throw new Error('Web Workers are unavailable.');
      const source = `try {\n` +
        `globalThis.__everythingPdfWorkerScriptUrl = ${JSON.stringify(scriptUrl)};\n` +
        `importScripts(globalThis.__everythingPdfWorkerScriptUrl);\n` +
        `if (!globalThis.EverythingPDFWorker?.WorkerMessageHandler) throw new Error('Missing PDF worker');\n` +
        `postMessage({ type: ${JSON.stringify(READY)} });\n` +
        `} catch (error) { postMessage({ type: ${JSON.stringify(FAILED)} }); }`;
      blobUrl = runtime.URL.createObjectURL(new runtime.Blob([source], { type: 'text/javascript' }));
      worker = new runtime.Worker(blobUrl, { name: 'everything-pdf', type: 'classic' });
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.addEventListener('messageerror', onError);
      timer = setTimeout(() => finish(new Error('The PDF worker did not become ready in time.')), timeoutMs);
    } catch (error) { finish(error); }
  });
}

/** One shared PDF.js worker, using its supported external Worker port API. */
export function createPdfWorkerLoader({ pdfjs, classicUrl, moduleUrl, timeoutMs = 12000,
  runtime = globalThis, onReady = () => {}, onFallback = () => {} }) {
  let shared = null, startup = null, nativePort = null;
  const get = () => {
    if (!shared || shared.destroyed) throw new Error('The PDF worker is not ready. Reopen the PDF.');
    return shared;
  };
  const prepare = () => {
    if (shared && !shared.destroyed) return Promise.resolve(shared);
    if (startup) return startup;
    nativePort?.terminate();
    nativePort = null;
    startup = (async () => {
      let candidate;
      try {
        nativePort = await startClassicPdfWorker(classicUrl, { timeoutMs, runtime });
        candidate = new pdfjs.PDFWorker({ name: 'everything-pdf', port: nativePort });
        await withWorkerTimeout(candidate.promise, timeoutMs, 'The PDF worker handshake timed out.');
        shared = candidate;
        onReady('classic');
        return shared;
      } catch (error) {
        candidate?.destroy();
        nativePort?.terminate();
        nativePort = null;
        onFallback(error);
      }
      // PDF.js decides whether its module worker is possible and otherwise uses
      // its maintained main-thread fallback. Bound that path as well: a blocked
      // or unavailable module must produce an error instead of a stuck editor.
      pdfjs.GlobalWorkerOptions.workerSrc = moduleUrl;
      const fallback = new pdfjs.PDFWorker({ name: 'everything-pdf-fallback' });
      try {
        await withWorkerTimeout(fallback.promise, timeoutMs, 'The PDF engine could not start. Reopen the app and try again.');
        shared = fallback;
        onReady('fallback');
        return shared;
      } catch (error) { fallback.destroy(); throw error; }
    })().finally(() => { startup = null; });
    return startup;
  };
  return { get, prepare };
}
