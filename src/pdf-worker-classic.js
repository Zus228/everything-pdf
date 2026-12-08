// The official compatibility build supplies required language polyfills, including
// Math.sumPrecise, inside the worker realm. It uses the same PDF.js core/version.
import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { installOutlineTransport } from './core/pdf-worker-outline.js';
installOutlineTransport(WorkerMessageHandler);
export { WorkerMessageHandler };
