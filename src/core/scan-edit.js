import {
  PDFName,
  degrees,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from 'pdf-lib';
import { assertSupportedText, color } from './document.js';
import { embedScanFont } from './scan-fonts.js';
import { addOcrTextLayer, imageFrame } from './ocr.js';
import { annotationsOf, pageUserUnit } from './structure.js';

/** Pixel coordinates refer to the rendered, cropped and rotated page, not its MediaBox. */
export function scanRect(rect, width, height) {
  if (![width, height].every((n) => Number.isInteger(n) && n > 0))
    throw new Error('Не удалось прочитать размеры страницы.');
  if (!rect || !['x0', 'y0', 'x1', 'y1'].every((key) => Number.isFinite(rect[key])))
    throw new Error('Выделите текст или область на странице.');
  const box = {
    x0: Math.max(0, Math.floor(Math.min(rect.x0, rect.x1))),
    y0: Math.max(0, Math.floor(Math.min(rect.y0, rect.y1))),
    x1: Math.min(width, Math.ceil(Math.max(rect.x0, rect.x1))),
    y1: Math.min(height, Math.ceil(Math.max(rect.y0, rect.y1))),
  };
  if (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2)
    throw new Error('Выделите область немного больше.');
  return box;
}

export function overlapsScanRect(a, b) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

/** Sample the paper around a selection; a median ignores isolated table rules and marks. */
export function scanBackground({ data, width, height }, rect) {
  const box = scanRect(rect, width, height);
  const channels = [[], [], []];
  const sample = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const at = 4 * (y * width + x);
    for (let c = 0; c < 3; c++)
      channels[c].push(Math.round(255 + ((data[at + c] - 255) * data[at + 3]) / 255));
  };
  const step = Math.max(1, Math.floor((box.x1 - box.x0 + box.y1 - box.y0) / 300));
  for (let x = box.x0; x < box.x1; x += step) {
    sample(x, box.y0 - 2);
    sample(x, box.y1 + 1);
  }
  for (let y = box.y0; y < box.y1; y += step) {
    sample(box.x0 - 2, y);
    sample(box.x1 + 1, y);
  }
  return (
    '#' +
    channels
      .map((values) => {
        values.sort((a, b) => a - b);
        return (values.length ? values[Math.floor(values.length / 2)] : 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}

/** Actually overwrite selected image pixels; never leave the old letters under an overlay. */
export function eraseScanPixels(image, rect, hex) {
  const { data, width, height } = image;
  if (data.length !== width * height * 4) throw new Error('Повреждено изображение страницы.');
  const box = scanRect(rect, width, height);
  color(hex);
  const rgb = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const pixels = new Uint8ClampedArray(data);
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++) {
      const at = 4 * (y * width + x);
      pixels.set([...rgb, 255], at);
    }
  return { data: pixels, width, height };
}

/**
 * Rebuild just the edited page from its already erased display image, then write native text.
 * Keep the page's original boxes, rotation, UserUnit and reference. Annotations are already
 * painted into the supplied image. Widgets are rejected so form fields cannot become orphans.
 * The caller's PdfSession provides atomic save, removal of retired objects, undo and redo.
 */
export async function replaceScannedRegion(
  doc,
  pageIndex,
  {
    backgroundPng,
    imageWidth,
    imageHeight,
    rect,
    text = '',
    sizePt = 12,
    hex = '#111111',
    variant = 'regular',
    fontFamily = 'noto',
    scaleX = 1,
    lineHeight = 1.25,
    anchor = null,
    fit = true,
    ocrResult,
  },
) {
  const box = scanRect(rect, imageWidth, imageHeight);
  const page = doc.getPage(pageIndex);
  if (
    (annotationsOf(page)?.asArray() || []).some(
      (entry) => doc.context.lookup(entry)?.get?.(PDFName.of('Subtype')) === PDFName.of('Widget'),
    )
  )
    throw new Error('На странице есть поля формы. Сначала сохраните её как обычную страницу PDF.');
  if (typeof text !== 'string' || text.length > 5000)
    throw new Error('Введите текст длиной не больше 5 000 символов.');
  if (!Number.isFinite(sizePt) || sizePt < 1 || sizePt > 300)
    throw new Error('Размер текста должен быть от 1 до 300 пт.');
  if (
    !Number.isFinite(scaleX) ||
    scaleX < 0.6 ||
    scaleX > 1.6 ||
    !Number.isFinite(lineHeight) ||
    lineHeight < 0.8 ||
    lineHeight > 3
  )
    throw new Error('Проверьте ширину букв и межстрочный интервал.');
  if (
    anchor &&
    (!Number.isFinite(anchor.x) ||
      !Number.isFinite(anchor.y) ||
      anchor.x < box.x0 - 5 ||
      anchor.x > box.x1 ||
      anchor.y < box.y0 ||
      anchor.y > box.y1)
  )
    throw new Error('Исходная строка выходит за выделение. Выделите слово целиком.');
  const ink = color(hex);
  const frame = imageFrame(page, { imageWidth, imageHeight });
  const image = await doc.embedPng(backgroundPng);
  if (image.width !== imageWidth || image.height !== imageHeight)
    throw new Error('Размер изображения изменился. Распознайте страницу заново.');
  const rotation = (Math.atan2(frame.along[1], frame.along[0]) * 180) / Math.PI;
  let font,
    size,
    ascent = 0,
    descent = 0;
  let lines = text.split(/\r\n?|\n/);
  if (text.trim()) {
    font = await embedScanFont(doc, fontFamily, variant, text);
    text = assertSupportedText(font, text);
    lines = text.split(/\r\n?|\n/);
    const face = font.embedder.font;
    for (const char of text.replace(/\s/g, '')) {
      const glyph = face.glyphForCodePoint(char.codePointAt(0));
      if (glyph && !glyph.codePoints.length) glyph.codePoints = [char.codePointAt(0)];
    }
    for (const line of lines)
      for (const glyph of face.layout(line, font.embedder.fontFeatures).glyphs) {
        ascent = Math.max(ascent, glyph.bbox.maxY / face.unitsPerEm);
        descent = Math.min(descent, glyph.bbox.minY / face.unitsPerEm);
      }
    size = sizePt / pageUserUnit(page);
    const width = Math.max(0.01, ...lines.map((line) => font.widthOfTextAtSize(line, 1))) * scaleX;
    const height = Math.max(0.1, ascent - descent + (lines.length - 1) * lineHeight);
    const maxWidth = ((box.x1 - (anchor?.x ?? box.x0)) * frame.sx) / width;
    const below = -descent + (lines.length - 1) * lineHeight;
    const maxHeight = anchor
      ? Math.min(
          ascent > 0 ? ((anchor.y - box.y0) * frame.sy) / ascent : Infinity,
          below > 0 ? ((box.y1 - anchor.y) * frame.sy) / below : Infinity,
        )
      : ((box.y1 - box.y0) * frame.sy) / height;
    if (fit) size = Math.min(size, maxWidth, maxHeight);
    if (size * pageUserUnit(page) < 1)
      throw new Error('Текст не помещается. Увеличьте выделенную область или сократите текст.');
    if (!fit && (size > maxWidth + 0.01 || size > maxHeight + 0.01))
      throw new Error('Текст выходит за область. Увеличьте её или включите подбор размера.');
  }
  // All validation and font/image loading finish before replacing the page's content.
  page.node.set(PDFName.of('Resources'), doc.context.obj({}));
  page.node.set(PDFName.of('Contents'), doc.context.obj([]));
  page.node.set(PDFName.of('Annots'), doc.context.obj([]));
  page.node.delete(PDFName.of('Group'));
  page.node.delete(PDFName.of('StructParents'));
  const [x, y] = frame.point(0, imageHeight);
  page.drawImage(image, {
    x,
    y,
    width: imageWidth * frame.sx,
    height: imageHeight * frame.sy,
    rotate: degrees(rotation),
  });
  if (font) {
    const [tx, ty] = frame.point(
      anchor?.x ?? box.x0,
      anchor?.y ?? box.y0 + (ascent * size) / frame.sy,
    );
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(
        frame.along[0] * scaleX,
        frame.along[1] * scaleX,
        frame.up[0],
        frame.up[1],
        tx,
        ty,
      ),
    );
    page.drawText(text, {
      x: 0,
      y: 0,
      font,
      size,
      color: ink,
      lineHeight: size * lineHeight,
    });
    page.pushOperators(popGraphicsState());
  }
  // Preserve search/copy for the rest of the scan, but never retain the replaced words.
  if (ocrResult) {
    const keep = (word) => word.bbox && !overlapsScanRect(word.bbox, box);
    await addOcrTextLayer(doc, pageIndex, {
      ...ocrResult,
      words: ocrResult.words.filter(keep),
      lines: (ocrResult.lines || []).map((line) => ({ ...line, words: line.words.filter(keep) })),
    });
  }
  return { sizePt: size ? size * pageUserUnit(page) : null };
}
