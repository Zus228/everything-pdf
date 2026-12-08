import { overlapsScanRect, scanBackground, scanRect } from './core/scan-edit.js';
import { loadScanCanvasFont, SCAN_FONTS, SCAN_VARIANTS } from './core/scan-fonts.js';

const median = (values) => {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
};
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const hex = (value) => '#' + value.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
const canvasFont = (family, variant, size = 100) =>
  `${variant.toLowerCase().includes('italic') ? 'italic ' : ''}${variant.startsWith('bold') ? '700' : '400'} ${size}px "${family}"`;

/** Dominant contrasting ink, rather than antialiased edge gray or a red handwritten mark. */
export function scanInk(image, box, paper) {
  const background = rgb(paper),
    bins = new Map();
  for (let y = box.y0; y < box.y1; y++)
    for (let x = box.x0; x < box.x1; x++) {
      const at = 4 * (y * image.width + x),
        alpha = image.data[at + 3] / 255;
      const c = [0, 1, 2].map((n) => 255 + (image.data[at + n] - 255) * alpha);
      if (Math.hypot(...c.map((n, i) => n - background[i])) < 65) continue;
      const key = c.map((n) => Math.floor(n / 32)).join(':');
      let bin = bins.get(key);
      if (!bin) bins.set(key, (bin = [[], [], []]));
      c.forEach((n, i) => bin[i].push(n));
    }
  const bin = [...bins.values()].sort((a, b) => b[0].length - a[0].length)[0];
  return bin ? hex(bin.map(median)) : '#111111';
}

function sourceMask(image, box, paper, ink, width, height) {
  const bg = rgb(paper),
    fg = rgb(ink),
    vector = fg.map((n, i) => n - bg[i]);
  const norm = vector.reduce((sum, n) => sum + n * n, 0) || 1;
  const mask = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sx = Math.min(box.x1 - 1, Math.floor(box.x0 + ((x + 0.5) * (box.x1 - box.x0)) / width));
      const sy = Math.min(
        box.y1 - 1,
        Math.floor(box.y0 + ((y + 0.5) * (box.y1 - box.y0)) / height),
      );
      const at = 4 * (sy * image.width + sx);
      const c = [0, 1, 2].map((i) => 255 + ((image.data[at + i] - 255) * image.data[at + 3]) / 255);
      const projection = Math.max(
        0,
        Math.min(1, vector.reduce((sum, n, i) => sum + (c[i] - bg[i]) * n, 0) / norm),
      );
      const residual = Math.hypot(...c.map((n, i) => n - bg[i] - projection * vector[i]));
      mask[y * width + x] = residual < 80 ? projection : 0;
    }
  return mask;
}

function similarity(a, b, width, height) {
  let totalA = 0,
    totalB = 0,
    overlap = 0,
    nearA = 0,
    nearB = 0;
  const maxNear = (mask, x, y) => {
    let max = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx,
          yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < width && yy < height)
          max = Math.max(max, mask[yy * width + xx]);
      }
    return max;
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      totalA += a[i];
      totalB += b[i];
      overlap += Math.min(a[i], b[i]);
      if (a[i]) nearA += Math.min(a[i], maxNear(b, x, y));
      if (b[i]) nearB += Math.min(b[i], maxNear(a, x, y));
    }
  const total = totalA + totalB || 1;
  return 0.6 * (1 - (2 * overlap) / total) + 0.4 * (1 - (nearA + nearB) / total);
}

/**
 * Fit local font faces to the original word's ink, independently of the replacement text.
 * The result is an approximation from pixels, never a claim to identify an absent font file.
 * Canvas/font loaders are injected by tests so the same matcher runs without a browser.
 */
export async function matchScanStyle(
  image,
  result,
  selection,
  heightPt,
  {
    signal,
    onProgress,
    createCanvas = () => document.createElement('canvas'),
    loadFont = loadScanCanvasFont,
    families = Object.keys(SCAN_FONTS),
  } = {},
) {
  const box = scanRect(selection, image.width, image.height);
  const words = (result.words || []).filter(
    (word) => word.bbox && overlapsScanRect(word.bbox, box) && /[\p{L}\p{N}]/u.test(word.text),
  );
  const ranked = words
    .filter((word) => word.text.length <= 40)
    .sort(
      (a, b) =>
        Math.min(b.text.length, 16) * (b.confidence || 50) -
        Math.min(a.text.length, 16) * (a.confidence || 50),
    );
  const reference = ranked[0];
  if (!reference) return null;
  const area = scanRect(reference.bbox, image.width, image.height);
  const paper = scanBackground(image, box),
    ink = scanInk(image, area, paper);
  const originalWidth = area.x1 - area.x0,
    originalHeight = area.y1 - area.y0;
  const factor = Math.min(1, 320 / originalWidth, 80 / originalHeight);
  const width = Math.max(2, Math.round(originalWidth * factor));
  const height = Math.max(2, Math.round(originalHeight * factor));
  const target = sourceMask(image, area, paper, ink, width, height);
  if (target.reduce((sum, value) => sum + value, 0) < 2) return null;
  const canvas = createCanvas();
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fontKerning = 'none';
  const candidates = [];
  let done = 0;
  try {
    for (const family of families)
      for (const variant of SCAN_VARIANTS) {
        signal?.throwIfAborted();
        const name = await loadFont(family, variant);
        signal?.throwIfAborted();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.font = canvasFont(name, variant);
        const m = ctx.measureText(reference.text);
        const inkWidth = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
        const inkHeight = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
        if (!(inkWidth > 0 && inkHeight > 0)) continue;
        const sizePx = (originalHeight * 100) / inkHeight;
        const naturalWidth = (inkWidth * sizePx) / 100;
        const scaleX = originalWidth / naturalWidth;
        ctx.setTransform(width / inkWidth, 0, 0, height / inkHeight, 0, 0);
        ctx.fillStyle = '#000';
        ctx.fillText(reference.text, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        const mask = new Float32Array(width * height);
        for (let i = 0; i < mask.length; i++) mask[i] = pixels[4 * i + 3] / 255;
        const score = similarity(target, mask, width, height) + 0.14 * Math.abs(Math.log(scaleX));
        candidates.push({ family, variant, name, sizePx, scaleX, score });
        onProgress?.(++done / (families.length * SCAN_VARIANTS.length));
      }
    candidates.sort((a, b) => a.score - b.score);
    const best = candidates[0];
    if (!best) return null;
    const first = words[0];
    ctx.font = canvasFont(best.name, best.variant);
    const m = ctx.measureText(first.text);
    const scaleX = Math.max(0.6, Math.min(1.6, best.scaleX));
    const baseline = first.bbox.y0 + (m.actualBoundingBoxAscent * best.sizePx) / 100;
    const selectedLines = (result.lines || []).filter((line) =>
      line.words?.some((word) => words.includes(word)),
    );
    const baselines = selectedLines
      .map((line) => line.baseline?.y0)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const distances = baselines
      .slice(1)
      .map((n, i) => n - baselines[i])
      .filter((n) => n > best.sizePx * 0.8 && n < best.sizePx * 3);
    return {
      family: best.family,
      variant: best.variant,
      sizePt: (best.sizePx * heightPt) / image.height,
      hex: ink,
      paper,
      scaleX,
      lineHeight: distances.length ? median(distances) / best.sizePx : 1.25,
      anchor: {
        x: first.bbox.x0 + ((m.actualBoundingBoxLeft * best.sizePx) / 100) * scaleX,
        y: baseline,
      },
      approximate: true,
      strongMatch: best.score < 0.2 && reference.text.length >= 4,
      score: best.score,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}
