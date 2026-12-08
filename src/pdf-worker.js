import { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { installOutlineTransport } from './core/pdf-worker-outline.js';
installOutlineTransport(WorkerMessageHandler);
// PDF.js imports this same entry for its main-thread fallback.
export { WorkerMessageHandler };
