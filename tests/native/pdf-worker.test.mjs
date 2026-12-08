import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker as Thread } from 'node:worker_threads';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { startClassicPdfWorker, createPdfWorkerLoader, withWorkerTimeout } from '../../src/lib/pdf-worker-startup.js';

const assetDir = new URL('../../dist/assets/', import.meta.url);
const scriptFile = (await readdir(assetDir)).find(name => /^pdf-worker-classic-.*\.js$/.test(name));
assert.ok(scriptFile, 'Run npm run build before the native worker check.');
const scriptUrl = new URL(scriptFile, assetDir).href;

function nativeRuntime() {
  const blobs = new Map(), workers = [], revoked = [];
  class MemoryBlob { constructor(parts) { this.source = parts.join(''); } }
  class BrowserWorker extends EventTarget {
    constructor(url) {
      super();
      const bootstrap = blobs.get(url).source;
      this.thread = new Thread(`
        const { parentPort } = require('node:worker_threads');
        const { readFileSync } = require('node:fs');
        const { fileURLToPath } = require('node:url');
        const { runInThisContext } = require('node:vm');
        const listeners = new Set();
        globalThis.self = globalThis;
        globalThis.onmessage = null;
        globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
        globalThis.addEventListener = (type, fn, options) => {
          if (type !== 'message') return;
          listeners.add(fn);
          options?.signal?.addEventListener('abort', () => listeners.delete(fn), { once: true });
        };
        globalThis.removeEventListener = (type, fn) => listeners.delete(fn);
        parentPort.on('message', data => { for (const fn of listeners) fn({ data }); });
        globalThis.importScripts = url => runInThisContext(readFileSync(fileURLToPath(url), 'utf8'), { filename: url });
        globalThis.process = undefined;
        ${bootstrap}
      `, { eval: true });
      this.thread.on('message', data => this.dispatchEvent(new MessageEvent('message', { data })));
      this.thread.on('error', error => { this.error = error; this.dispatchEvent(new Event('error')); });
      workers.push(this);
    }
    postMessage(data, transfer) { this.thread.postMessage(data, transfer); }
    terminate() { this.terminated = true; return this.thread.terminate(); }
  }
  return { Worker: BrowserWorker, Blob: MemoryBlob, workers, revoked,
    URL: { createObjectURL(blob) { const url = `blob:fixture/${blobs.size}`; blobs.set(url, blob); return url; },
      revokeObjectURL(url) { revoked.push(url); blobs.delete(url); } } };
}

test('classic IIFE processes a PDF through the real PDF.js Worker port protocol', async () => {
  const runtime = nativeRuntime(), modes = [];
  const loader = createPdfWorkerLoader({ pdfjs, classicUrl: scriptUrl, moduleUrl: 'unused', runtime,
    timeoutMs: 4000, onReady: mode => modes.push(mode), onFallback: error => { throw error; } });
  const first = loader.prepare();
  assert.equal(loader.prepare(), first, 'concurrent opens share the startup');
  const worker = await first;
  assert.equal(worker.port, runtime.workers[0]);
  assert.deepEqual(modes, ['classic']);
  assert.equal(runtime.revoked.length, 1, 'bootstrap revoked after ready, never early');
  const doc = await PDFDocument.create();
  doc.addPage([300, 200]).drawText('Classic worker verified', { x: 20, y: 150, size: 14 });
  const task = pdfjs.getDocument({ data: await doc.save(), worker,
    useWorkerFetch: false, isEvalSupported: false,
    standardFontDataUrl: fileURLToPath(new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)) });
  try {
    const pdf = await withWorkerTimeout(task.promise, 4000, 'PDF parse timed out');
    assert.equal(pdf.numPages, 1);
    const content = await (await pdf.getPage(1)).getTextContent();
    assert.equal(content.items.filter(item => item.str).map(item => item.str).join(''), 'Classic worker verified');
    await task.destroy();
    assert.equal(worker.destroyed, false, 'closing one document keeps its supplied worker alive');
    assert.equal(await loader.prepare(), worker, 'Home → Open reuses the prepared worker');
    const second = pdfjs.getDocument({ data: await doc.save(), worker, useWorkerFetch: false, isEvalSupported: false });
    try {
      assert.equal((await withWorkerTimeout(second.promise, 4000, 'Reopen timed out')).numPages, 1);
      assert.equal(runtime.workers.length, 1);
    } finally { await second.destroy(); }
  } finally { await task.destroy(); worker.destroy(); await runtime.workers[0].terminate(); }
});

test('failed import terminates the native worker and rejects instead of hanging', async () => {
  const runtime = nativeRuntime();
  await assert.rejects(startClassicPdfWorker('file:///missing-everythingpdf-worker.js', { runtime, timeoutMs: 500 }), /could not start/);
  assert.equal(runtime.workers[0].terminated, true);
  assert.equal(runtime.revoked.length, 1);
});

test('silent workers hit a bounded timeout and are terminated', async () => {
  let terminated = false, revoked = false;
  class SilentWorker extends EventTarget { terminate() { terminated = true; } }
  await assert.rejects(startClassicPdfWorker(scriptUrl, { timeoutMs: 15, runtime: {
    Worker: SilentWorker, Blob: class {}, URL: { createObjectURL: () => 'blob:silent', revokeObjectURL: () => { revoked = true; } },
  } }), /did not become ready/);
  assert.equal(terminated, true); assert.equal(revoked, true);
});

test('unavailable workers use the supported PDF.js fallback once', async () => {
  const modes = [], instances = [];
  class FallbackWorker { constructor() { this.promise = Promise.resolve(); instances.push(this); } destroy() { this.destroyed = true; } }
  const fakePdfjs = { PDFWorker: FallbackWorker, GlobalWorkerOptions: {} };
  const loader = createPdfWorkerLoader({ pdfjs: fakePdfjs, classicUrl: scriptUrl, moduleUrl: 'fallback.mjs',
    runtime: { Worker: undefined }, timeoutMs: 20, onReady: mode => modes.push(mode) });
  const first = await loader.prepare();
  assert.equal(await loader.prepare(), first);
  assert.equal(fakePdfjs.GlobalWorkerOptions.workerSrc, 'fallback.mjs');
  assert.equal(instances.length, 1); assert.deepEqual(modes, ['fallback']);
});

test('a stalled fallback rejects, destroys its instance, and permits another attempt', async () => {
  const instances = [];
  class StalledWorker { constructor() { this.promise = new Promise(() => {}); instances.push(this); } destroy() { this.destroyed = true; } }
  const loader = createPdfWorkerLoader({ pdfjs: { PDFWorker: StalledWorker, GlobalWorkerOptions: {} },
    classicUrl: scriptUrl, moduleUrl: 'fallback.mjs', runtime: { Worker: undefined }, timeoutMs: 15 });
  await assert.rejects(loader.prepare(), /engine could not start/);
  await assert.rejects(loader.prepare(), /engine could not start/);
  assert.equal(instances.length, 2); assert.ok(instances.every(worker => worker.destroyed));
});

test('real PDF.js fallback parses a PDF when browser workers are unavailable', async () => {
  const fallbackFile = (await readdir(assetDir)).find(name => /^pdf-worker-(?!classic-).*\.js$/.test(name));
  assert.ok(fallbackFile);
  const modes = [];
  const loader = createPdfWorkerLoader({ pdfjs, classicUrl: scriptUrl,
    moduleUrl: new URL(fallbackFile, assetDir).href, runtime: { Worker: undefined }, timeoutMs: 4000,
    onReady: mode => modes.push(mode) });
  const worker = await loader.prepare();
  const doc = await PDFDocument.create(); doc.addPage([200, 200]);
  const task = pdfjs.getDocument({ data: await doc.save(), worker, isEvalSupported: false });
  try {
    assert.equal((await withWorkerTimeout(task.promise, 4000, 'Fallback parse timed out')).numPages, 1);
    assert.deepEqual(modes, ['fallback']);
    assert.equal(await loader.prepare(), worker, 'fallback is cached between PDF opens');
  } finally { await task.destroy(); worker.destroy(); }
});
