import { build } from 'rolldown';
import { fileURLToPath } from 'node:url';

/** Build a classic worker without runtime ESM imports or opaque-origin module workers. */
export async function compileClassicWorker() {
  const result = await build({
    input: fileURLToPath(new URL('../src/pdf-worker-classic.js', import.meta.url)),
    platform: 'browser',
    transform: {
      // Emscripten's image decoders need their script location. The bootstrap
      // supplies the actual protected URL before importScripts executes this file.
      define: { 'import.meta.url': 'globalThis.__everythingPdfWorkerScriptUrl' },
    },
    output: {
      format: 'iife', name: 'EverythingPDFWorker', minify: true,
      codeSplitting: false,
    },
    write: false,
  });
  const chunks = result.output.filter((item) => item.type === 'chunk');
  if (chunks.length !== 1 || chunks[0].imports.length || chunks[0].dynamicImports.length)
    throw new Error('The classic PDF worker must be a single self-contained script.');
  return chunks[0].code;
}
