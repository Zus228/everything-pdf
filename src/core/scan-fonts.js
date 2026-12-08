import { assertSupportedText, embedFont, textVariant } from './document.js';
import { checkedFontData } from './font-data.js';

export const SCAN_FONTS = {
  noto: { label: 'Noto Sans', prefix: 'NotoSans', folder: 'fonts/' },
  sans: { label: 'Liberation Sans (похож на Arial)', prefix: 'LiberationSans' },
  narrow: { label: 'Liberation Sans Narrow', prefix: 'LiberationSansNarrow' },
  serif: { label: 'Liberation Serif (похож на Times)', prefix: 'LiberationSerif' },
  mono: { label: 'Liberation Mono', prefix: 'LiberationMono' },
  carlito: { label: 'Carlito (похож на Calibri)', prefix: 'Carlito' },
};
export const SCAN_VARIANTS = ['regular', 'bold', 'italic', 'boldItalic'];
const suffix = { regular: 'Regular', bold: 'Bold', italic: 'Italic', boldItalic: 'BoldItalic' };

export function scanFontFile(family = 'noto', variant = 'regular') {
  const face = SCAN_FONTS[family];
  if (!face || !suffix[variant]) throw new Error('Выберите доступный шрифт и начертание.');
  return `${face.folder || 'fonts/scan/'}${face.prefix}-${suffix[variant]}.ttf`;
}
const bytes = new Map();
export function scanFontBytes(family, variant) {
  const file = scanFontFile(family, variant);
  if (!bytes.has(file))
    bytes.set(
      file,
      fetch(`${import.meta.env?.BASE_URL || './'}${file}`)
        .then((response) => {
          if (!response.ok) throw new Error('Не удалось загрузить шрифт. Повторите подбор.');
          return response.arrayBuffer();
        })
        .then((data) => new Uint8Array(checkedFontData(data, 'text')))
        .catch((error) => {
          bytes.delete(file);
          throw error;
        }),
    );
  return bytes.get(file);
}
const embedded = new WeakMap();
export async function embedScanFont(doc, family = 'noto', variant = 'regular', text = '') {
  scanFontFile(family, variant);
  if (family === 'noto') return embedFont(doc, variant, text);
  let fonts = embedded.get(doc);
  if (!fonts) embedded.set(doc, (fonts = new Map()));
  const key = `${family}:${variant}`;
  if (!fonts.has(key))
    fonts.set(
      key,
      (async () => {
        const [data, { default: fontkit }] = await Promise.all([
          scanFontBytes(family, variant),
          import('@pdf-lib/fontkit'),
        ]);
        doc.registerFontkit(fontkit);
        // Fontkit's subset writer corrupts Carlito's composite Cyrillic outlines (for
        // example а/л/у): extraction still succeeds, but PDF viewers paint missing glyphs.
        // Embed that face intact so previews, saved files and later scan edits agree.
        const font = await doc.embedFont(data, { subset: family !== 'carlito' });
        const encode = font.encodeText.bind(font),
          width = font.widthOfTextAtSize.bind(font);
        font.encodeText = (value) => encode(assertSupportedText(font, value));
        font.widthOfTextAtSize = (value, size) => width(assertSupportedText(font, value), size);
        return font;
      })().catch((error) => {
        fonts.delete(key);
        throw error;
      }),
    );
  return fonts.get(key);
}

const loaded = new Map();
/** Canvas and saved PDFs use exactly the same bundled font bytes. */
export function loadScanCanvasFont(family, variant) {
  const key = `${family}:${variant}`;
  if (!loaded.has(key))
    loaded.set(
      key,
      (async () => {
        const font = new FontFace(`ScanMatch-${family}`, await scanFontBytes(family, variant), {
          weight: variant.startsWith('bold') ? '700' : '400',
          style: variant.toLowerCase().includes('italic') ? 'italic' : 'normal',
        });
        await font.load();
        document.fonts.add(font);
        return `ScanMatch-${family}`;
      })().catch((error) => {
        loaded.delete(key);
        throw error;
      }),
    );
  return loaded.get(key);
}
export { textVariant };
