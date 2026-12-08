import { expect, it, afterEach, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { PDFDocument, PDFName, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { matchScanStyle, scanInk } from '../src/scan-style.js';
import { scanFontFile, SCAN_FONTS, SCAN_VARIANTS } from '../src/core/scan-fonts.js';
import { eraseScanPixels, replaceScannedRegion } from '../src/core/scan-edit.js';
import { PdfSession } from '../src/core/document.js';

afterEach(() => vi.restoreAllMocks());
const loaded = new Set();
async function loadFont(family, variant) {
  const name = `Fixture-${family}-${variant}`;
  if (!loaded.has(name)) {
    const path = fileURLToPath(
      new URL(`../public/${scanFontFile(family, variant)}`, import.meta.url),
    );
    if (!GlobalFonts.registerFromPath(path, name)) throw new Error('Could not load test font');
    loaded.add(name);
  }
  return name;
}
async function fixture(family, variant, text = 'Шпаргалка') {
  const name = await loadFont(family, variant);
  const canvas = createCanvas(700, 200),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f3edda';
  ctx.fillRect(0, 0, 700, 200);
  ctx.font = `${variant.toLowerCase().includes('italic') ? 'italic ' : ''}${variant.startsWith('bold') ? '700' : '400'} 44px "${name}"`;
  ctx.fillStyle = '#214d75';
  ctx.fillText(text, 60, 120);
  const image = ctx.getImageData(0, 0, 700, 200);
  let x0 = 700,
    y0 = 200,
    x1 = 0,
    y1 = 0;
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 700; x++) {
      const at = 4 * (y * 700 + x);
      if (
        Math.abs(image.data[at] - 243) +
          Math.abs(image.data[at + 1] - 237) +
          Math.abs(image.data[at + 2] - 218) <
        50
      )
        continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  const bbox = { x0, y0, x1, y1 };
  const word = { text, bbox, confidence: 98 };
  const result = { width: 700, height: 200, words: [word], lines: [{ words: [word] }] };
  const selection = { x0: x0 - 3, y0: y0 - 3, x1: x1 + 3, y1: y1 + 3 };
  return { canvas, image, result, selection };
}
const matchOptions = { createCanvas: () => createCanvas(1, 1), loadFont };

it.each([
  ['sans', 'regular'],
  ['sans', 'bold'],
  ['serif', 'italic'],
  ['mono', 'bold'],
  ['narrow', 'regular'],
  ['carlito', 'bold'],
  ['noto', 'boldItalic'],
])(
  'matches the real %s %s face, size, color and baseline from Cyrillic pixels',
  async (family, variant) => {
    const input = await fixture(family, variant);
    const style = await matchScanStyle(
      input.image,
      input.result,
      input.selection,
      100,
      matchOptions,
    );
    expect(style.family).toBe(family);
    expect(style.variant).toBe(variant);
    expect(Math.abs(style.sizePt - 22)).toBeLessThan(1.5);
    expect(Math.abs(style.anchor.y - 120)).toBeLessThan(2);
    expect(Math.abs(style.anchor.x - 60)).toBeLessThan(2);
    expect(Math.abs(style.scaleX - 1)).toBeLessThan(0.1);
    expect(style.hex).toBe('#214d75');
    expect(style.paper).toBe('#f3edda');
  },
);

it('embeds the matched family and preserves its baseline after saving and reopening', async () => {
  const input = await fixture('serif', 'bold');
  const style = await matchScanStyle(input.image, input.result, input.selection, 100, matchOptions);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const path = String(url).replace(/^.*?fonts\//, 'fonts/');
    const bytes = await readFile(new URL(`../public/${path}`, import.meta.url));
    return new Response(bytes);
  });
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(input.canvas.toBuffer('image/png'));
  doc.addPage([350, 100]).drawImage(image, { x: 0, y: 0, width: 350, height: 100 });
  const clean = eraseScanPixels(input.image, input.selection, style.paper);
  const canvas = createCanvas(700, 200),
    ctx = canvas.getContext('2d');
  const rgba = ctx.createImageData(700, 200);
  rgba.data.set(clean.data);
  ctx.putImageData(rgba, 0, 0);
  const session = new PdfSession(await doc.save());
  await session.change((document) =>
    replaceScannedRegion(document, 0, {
      backgroundPng: canvas.toBuffer('image/png'),
      imageWidth: 700,
      imageHeight: 200,
      rect: input.selection,
      text: 'Документ',
      sizePt: style.sizePt,
      variant: style.variant,
      fontFamily: style.family,
      hex: style.hex,
      anchor: style.anchor,
      scaleX: style.scaleX,
      fit: true,
    }),
  );
  const reopened = await PDFDocument.load(session.bytes);
  const names = reopened.context
    .enumerateIndirectObjects()
    .map(([, object]) => object.get?.(PDFName.of('BaseFont'))?.toString() || '')
    .filter(Boolean)
    .join(' ');
  expect(names).toContain('LiberationSerif-Bold');
  const task = pdfjs.getDocument({ data: session.bytes.slice() });
  const pdf = await task.promise;
  try {
    const text = (await (await pdf.getPage(1)).getTextContent()).items.find(
      (item) => item.str === 'Документ',
    );
    expect(text).toBeTruthy();
    expect(Math.abs(text.transform[4] - style.anchor.x / 2)).toBeLessThan(0.01);
    expect(Math.abs(text.transform[5] - (200 - style.anchor.y) / 2)).toBeLessThan(0.01);
  } finally {
    await task.destroy();
  }
});

it('can cancel matching and leaves non-text selections for manual setup', async () => {
  const input = await fixture('sans', 'regular');
  const controller = new AbortController();
  controller.abort();
  await expect(
    matchScanStyle(input.image, input.result, input.selection, 100, {
      ...matchOptions,
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(await matchScanStyle(input.image, { words: [] }, input.selection, 100, matchOptions)).toBe(
    null,
  );
});

it('chooses the main text color over an overlapping colored note', async () => {
  const input = await fixture('sans', 'regular');
  const ctx = input.canvas.getContext('2d');
  ctx.fillStyle = '#cc2222';
  ctx.fillRect(75, 110, 40, 2);
  const image = ctx.getImageData(0, 0, 700, 200);
  expect(scanInk(image, input.selection, '#f3edda')).toBe('#214d75');
});

async function renderedPixels(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  } finally {
    await task.destroy();
  }
}

it.each(
  Object.keys(SCAN_FONTS).flatMap((family) => SCAN_VARIANTS.map((variant) => [family, variant])),
)(
  'renders every Cyrillic glyph in %s %s after a real save, matching the full font',
  async (family, variant) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url).replace(/^.*?fonts\//, 'fonts/');
      return new Response(await readFile(new URL(`../public/${path}`, import.meta.url)));
    });
    const text = 'Шпаргалка Залупа ёж';
    const blank = createCanvas(900, 240),
      ctx = blank.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 900, 240);
    const backgroundPng = blank.toBuffer('image/png');
    const doc = await PDFDocument.create();
    doc.addPage([450, 120]);
    await replaceScannedRegion(doc, 0, {
      backgroundPng,
      imageWidth: 900,
      imageHeight: 240,
      rect: { x0: 10, y0: 10, x1: 890, y1: 230 },
      text,
      sizePt: 22,
      anchor: { x: 40, y: 160 },
      fit: false,
      fontFamily: family,
      variant,
    });
    const actual = await renderedPixels(await doc.save());
    const reference = await PDFDocument.create();
    reference.registerFontkit(fontkit);
    const data = await readFile(
      new URL(`../public/${scanFontFile(family, variant)}`, import.meta.url),
    );
    const font = await reference.embedFont(data, { subset: false });
    reference
      .addPage([450, 120])
      .drawText(text, { font, x: 20, y: 40, size: 22, color: rgb(17 / 255, 17 / 255, 17 / 255) });
    const expected = await renderedPixels(await reference.save());
    let expectedInk = 0,
      difference = 0;
    for (let i = 0; i < actual.length; i += 4) {
      expectedInk += 255 - expected[i];
      difference += Math.abs(expected[i] - actual[i]);
    }
    expect(difference / expectedInk).toBeLessThan(0.015);
  },
);
