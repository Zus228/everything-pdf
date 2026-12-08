import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfSession } from '../src/core/document.js';
import { inspectText } from '../src/core/text-edit.js';
import {
  eraseScanPixels,
  replaceScannedRegion,
  scanBackground,
  scanRect,
} from '../src/core/scan-edit.js';

const fontFile = new URL('../public/fonts/NotoSans-Regular.ttf', import.meta.url);
let fontBytes;
beforeEach(async () => {
  fontBytes ??= await readFile(fontFile);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(fontBytes.slice()));
});
afterEach(() => vi.restoreAllMocks());

async function render(bytes, index = 0, scale = 2) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(index + 1);
    const view = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(view.width), Math.ceil(view.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: view }).promise;
    return canvas;
  } finally {
    await task.destroy();
  }
}
function erased(canvas, rect, hex = '#ffffff') {
  const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const clean = eraseScanPixels(image, rect, hex);
  const out = createCanvas(canvas.width, canvas.height);
  const data = out.getContext('2d').createImageData(canvas.width, canvas.height);
  data.data.set(clean.data);
  out.getContext('2d').putImageData(data, 0, 0);
  return out.toBuffer('image/png');
}
async function scan() {
  GlobalFonts.registerFromPath(fontFile.pathname, 'ScanFixture');
  const canvas = createCanvas(600, 400),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 600, 400);
  ctx.fillStyle = '#111111';
  ctx.font = '36px ScanFixture';
  ctx.fillText('СТАРОЕ', 40, 110);
  ctx.fillText('СОСЕД', 40, 235);
  ctx.strokeStyle = '#cc2222';
  ctx.lineWidth = 3;
  ctx.strokeRect(350, 160, 120, 60);
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(canvas.toBuffer('image/png'));
  doc.addPage([300, 200]).drawImage(image, { x: 0, y: 0, width: 300, height: 200 });
  doc.addPage([300, 200]).drawImage(image, { x: 0, y: 0, width: 300, height: 200 });
  return doc;
}
const rect = { x0: 35, y0: 70, x1: 250, y1: 125 };

it('replaces image text with editable Cyrillic, preserving other pixels/pages and undo', async () => {
  const source = await scan();
  const session = new PdfSession(await source.save());
  const initial = session.bytes.slice();
  const before = await render(initial);
  const otherBefore = await render(initial, 1);
  await session.change((doc) =>
    replaceScannedRegion(doc, 0, {
      backgroundPng: erased(before, rect),
      imageWidth: 600,
      imageHeight: 400,
      rect,
      text: 'Новый текст',
      sizePt: 18,
      fit: true,
      ocrResult: {
        width: 600,
        height: 400,
        words: [
          { text: 'СТАРОЕ', bbox: { x0: 40, y0: 80, x1: 200, y1: 112 } },
          { text: 'СОСЕД', bbox: { x0: 40, y0: 205, x1: 190, y1: 237 } },
        ],
      },
    }),
  );
  const reopened = await PDFDocument.load(session.bytes);
  const task = pdfjs.getDocument({ data: session.bytes.slice() });
  const parsed = await task.promise;
  const page = await parsed.getPage(1);
  const text = (await page.getTextContent()).items.map((item) => item.str).join(' ');
  expect(text).toContain('Новый текст');
  expect(text).toContain('СОСЕД');
  expect(text).not.toContain('СТАРОЕ');
  const editable = await inspectText(reopened, 0, page, pdfjs.OPS);
  expect(editable.some((run) => run.text.includes('Новый текст') && run.editable !== false)).toBe(
    true,
  );
  await task.destroy();
  const after = await render(session.bytes);
  const a = before.getContext('2d').getImageData(0, 0, 600, 400).data;
  const b = after.getContext('2d').getImageData(0, 0, 600, 400).data;
  let changed = 0;
  for (let y = 0; y < 400; y++)
    for (let x = 0; x < 600; x++) {
      const at = 4 * (y * 600 + x);
      if (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2]) {
        changed++;
        if (!(x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1))
          throw new Error(`Changed pixels outside selected area at ${x},${y}`);
      }
    }
  expect(changed).toBeGreaterThan(100);
  const otherAfter = await render(session.bytes, 1);
  expect(otherAfter.toBuffer('image/png')).toEqual(otherBefore.toBuffer('image/png'));
  session.undo();
  expect(session.bytes).toEqual(initial);
  session.redo();
  expect(session.bytes).not.toEqual(initial);
});

it.each([0, 90, 180, 270])(
  'preserves crop, rotation %i and UserUnit while erasing',
  async (rotation) => {
    const doc = await scan(),
      page = doc.getPage(0);
    page.setCropBox(10, 15, 270, 160);
    page.setRotation(degrees(rotation));
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(1.5));
    const session = new PdfSession(await doc.save());
    const before = await render(session.bytes);
    const box = { x0: 10, y0: 10, x1: 45, y1: 45 };
    await session.change((document) =>
      replaceScannedRegion(document, 0, {
        backgroundPng: erased(before, box),
        imageWidth: before.width,
        imageHeight: before.height,
        rect: box,
        text: '',
      }),
    );
    const after = await render(session.bytes);
    const expected = createCanvas(before.width, before.height);
    const png = await (await import('@napi-rs/canvas')).loadImage(erased(before, box));
    expected.getContext('2d').drawImage(png, 0, 0);
    expect(after.toBuffer('image/png')).toEqual(expected.toBuffer('image/png'));
    const saved = (await PDFDocument.load(session.bytes)).getPage(0);
    expect(saved.getCropBox()).toEqual(page.getCropBox());
    expect(saved.getRotation().angle).toBe(rotation);
  },
);

it('rejects form widgets and oversized text without committing a page replacement', async () => {
  const doc = await scan();
  doc
    .getForm()
    .createTextField('Keep me')
    .addToPage(doc.getPage(0), { x: 180, y: 100, width: 80, height: 20 });
  const session = new PdfSession(await doc.save());
  const initial = session.bytes.slice();
  const picture = await render(initial);
  await expect(
    session.change((d) =>
      replaceScannedRegion(d, 0, {
        backgroundPng: erased(picture, rect),
        imageWidth: 600,
        imageHeight: 400,
        rect,
        text: 'Замена',
      }),
    ),
  ).rejects.toThrow('поля формы');
  expect(session.bytes).toEqual(initial);
  const plain = new PdfSession(await (await scan()).save());
  await expect(
    plain.change((d) =>
      replaceScannedRegion(d, 0, {
        backgroundPng: erased(picture, rect),
        imageWidth: 600,
        imageHeight: 400,
        rect,
        text: 'Очень длинный текст, который выходит за область',
        sizePt: 100,
        fit: false,
      }),
    ),
  ).rejects.toThrow('выходит за область');
  expect(plain.past).toHaveLength(0);
});

it('keeps the visible appearance of stamp annotations without leaving an old overlay', async () => {
  const doc = await scan(), page = doc.getPage(0);
  const appearance = doc.context.register(doc.context.flateStream(
    '0.8 0 0 rg 0 0 30 20 re f',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 30, 20], Resources: {} },
  ));
  const stamp = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Stamp',
    Rect: [180, 100, 210, 120], F: 4, AP: { N: appearance } }));
  page.node.set(PDFName.of('Annots'), doc.context.obj([stamp]));
  const session = new PdfSession(await doc.save());
  const before = await render(session.bytes);
  await session.change((d) => replaceScannedRegion(d, 0, {
    backgroundPng: erased(before, rect), imageWidth: 600, imageHeight: 400,
    rect, text: '',
  }));
  const after = await render(session.bytes);
  const a = before.getContext('2d').getImageData(360, 160, 60, 40).data;
  const b = after.getContext('2d').getImageData(360, 160, 60, 40).data;
  expect(b).toEqual(a);
  expect(b[0]).toBeGreaterThan(150);
  expect(b[1]).toBe(0);
  const saved = (await PDFDocument.load(session.bytes)).getPage(0);
  expect(saved.node.lookup(PDFName.of('Annots')).size()).toBe(0);
});

it('samples colored paper and overwrites only the clamped selection', () => {
  const canvas = createCanvas(40, 30),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ede4c9';
  ctx.fillRect(0, 0, 40, 30);
  ctx.fillStyle = '#000000';
  ctx.fillRect(12, 10, 15, 8);
  const image = ctx.getImageData(0, 0, 40, 30);
  const box = { x0: 10, y0: 8, x1: 29, y1: 20 };
  expect(scanBackground(image, box)).toBe('#ede4c9');
  const clean = eraseScanPixels(image, box, '#ede4c9');
  expect([...clean.data]).toEqual(
    Array.from({ length: 40 * 30 }, () => [237, 228, 201, 255]).flat(),
  );
  expect(scanRect({ x0: -5, y0: -4, x1: 50, y1: 40 }, 40, 30)).toEqual({
    x0: 0,
    y0: 0,
    x1: 40,
    y1: 30,
  });
  expect(() => scanRect({ x0: NaN, y0: 0, x1: 5, y1: 5 }, 40, 30)).toThrow();
});
