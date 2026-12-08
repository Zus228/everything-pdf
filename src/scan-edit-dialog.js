import { button, el, modal, toast } from './lib/ui.js';
import { eraseScanPixels, overlapsScanRect, scanBackground, scanRect } from './core/scan-edit.js';
import { SCAN_FONTS, textVariant } from './core/scan-fonts.js';
import { matchScanStyle } from './scan-style.js';
import './scan-edit.css';

/** A separate workspace for replacing image text; the open document changes only on Apply. */
export function showScanEditDialog({
  pageNumber,
  languages,
  defaultLanguage,
  signal,
  prepare,
  preview,
  apply,
}) {
  const controller = new AbortController();
  const language = el(
    'select',
    { class: 'input', 'aria-label': 'Язык распознавания скана' },
    languages.map(([value, label]) =>
      el('option', { value, selected: value === defaultLanguage }, label),
    ),
  );
  const status = el('p', { class: 'muted', role: 'status' }, 'Подготавливаю страницу…');
  const progress = el('progress', { max: 1, value: 0, 'aria-label': 'Распознавание скана' });
  const canvas = el('canvas', { 'aria-label': 'Предпросмотр редактируемой страницы' });
  const hits = el('div', { class: 'scan-edit-hits' });
  const highlight = el('div', { class: 'scan-edit-selection', hidden: true });
  const stage = el('div', { class: 'scan-edit-stage' }, canvas, hits, highlight);
  const filter = el('input', {
    type: 'search',
    class: 'input',
    placeholder: 'Найти распознанное слово',
    'aria-label': 'Найти распознанное слово',
  });
  const words = el('select', {
    class: 'input scan-edit-words',
    size: 5,
    'aria-label': 'Распознанные слова',
  });
  const original = el(
    'p',
    { class: 'muted scan-edit-original' },
    'Выберите слово или выделите область на странице.',
  );
  const replacement = el('textarea', {
    id: 'scan-replacement',
    class: 'input',
    rows: 3,
    maxlength: 5000,
    placeholder: 'Новый текст. Оставьте пустым, чтобы удалить надпись.',
  });
  const size = el('input', {
    id: 'scan-size',
    type: 'number',
    class: 'input',
    value: 12,
    min: 1,
    max: 300,
    step: 0.5,
  });
  const ink = el('input', { id: 'scan-ink', type: 'color', value: '#111111' });
  const paper = el('input', { id: 'scan-paper', type: 'color', value: '#ffffff' });
  const bold = el('input', { type: 'checkbox', id: 'scan-bold' });
  const italic = el('input', { type: 'checkbox', id: 'scan-italic' });
  const autoStyle = el('input', { type: 'checkbox', id: 'scan-auto-style', checked: true });
  const fontFamily = el(
    'select',
    { id: 'scan-font-family', class: 'input' },
    Object.entries(SCAN_FONTS).map(([value, face]) => el('option', { value }, face.label)),
  );
  const stretch = el('input', {
    id: 'scan-stretch',
    type: 'number',
    class: 'input',
    value: 100,
    min: 60,
    max: 160,
    step: 1,
  });
  const spacing = el('input', {
    id: 'scan-spacing',
    type: 'number',
    class: 'input',
    value: 1.25,
    min: 0.8,
    max: 3,
    step: 0.05,
  });
  const styleStatus = el(
    'p',
    { class: 'muted', role: 'status' },
    'Оформление подбирается по изображению выбранного слова. Точное совпадение зависит от качества скана.',
  );
  const fit = el('input', { type: 'checkbox', id: 'scan-fit', checked: true });
  const field = (label, control) =>
    el('div', { class: 'field' }, el('label', { for: control.id }, label), control);
  const check = (label, control) =>
    el('label', { class: 'checkbox-row', for: control.id }, el('span', {}, label), control);
  let prepared = null,
    pixels = null,
    selected = null,
    timer = null,
    previewController = null,
    generation = 0,
    working = false,
    dragging = null,
    suppressClick = false,
    matching = false,
    styleGeneration = 0,
    styleController = null,
    styleAnchor = null;
  const fail = (error) => {
    if (error?.name !== 'AbortError' && dialog.open)
      toast(error.message || 'Не удалось обработать страницу.', { error: true });
  };
  const makeData = async () => {
    if (!prepared || !selected) throw new Error('Выберите область для замены.');
    const erased = eraseScanPixels(pixels, selected, paper.value);
    const clean = document.createElement('canvas');
    clean.width = pixels.width;
    clean.height = pixels.height;
    try {
      clean
        .getContext('2d')
        .putImageData(new ImageData(erased.data, erased.width, erased.height), 0, 0);
      const blob = await new Promise((resolve) => clean.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Не удалось подготовить изображение страницы.');
      return {
        backgroundPng: new Uint8Array(await blob.arrayBuffer()),
        imageWidth: pixels.width,
        imageHeight: pixels.height,
        rect: { ...selected },
        text: replacement.value,
        sizePt: Number(size.value),
        hex: ink.value,
        variant: textVariant(bold.checked, italic.checked),
        fontFamily: fontFamily.value,
        scaleX: Number(stretch.value) / 100,
        lineHeight: Number(spacing.value),
        anchor: styleAnchor,
        fit: fit.checked,
        ocrResult: prepared.result,
      };
    } finally {
      clean.width = clean.height = 0;
    }
  };
  async function paint(blob, request) {
    const image = await createImageBitmap(blob);
    try {
      if (!dialog.open || (request != null && request !== generation)) return;
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
    } finally {
      image.close();
    }
  }
  function position(node, box) {
    Object.assign(node.style, {
      left: `${(100 * box.x0) / pixels.width}%`,
      top: `${(100 * box.y0) / pixels.height}%`,
      width: `${(100 * (box.x1 - box.x0)) / pixels.width}%`,
      height: `${(100 * (box.y1 - box.y0)) / pixels.height}%`,
    });
  }
  async function updatePreview() {
    if (!prepared || !selected || working || matching || !dialog.open) return;
    previewController?.abort();
    const request = ++generation;
    const own = (previewController = new AbortController());
    status.textContent = 'Готовлю предварительный результат…';
    try {
      const data = await makeData();
      if (request !== generation || !dialog.open) return;
      const image = await preview({ ...data, ocrResult: null }, own.signal);
      if (request !== generation || !dialog.open || own.signal.aborted) return;
      await paint(image, request);
      status.textContent = 'Предпросмотр. Нажмите «Заменить на странице», чтобы применить.';
    } catch (error) {
      if (!own.signal.aborted) fail(error);
    }
  }
  function schedulePreview() {
    clearTimeout(timer);
    generation++;
    previewController?.abort();
    timer = setTimeout(updatePreview, 350);
  }
  function selectBox(rect, text) {
    if (!pixels || working) return;
    try {
      selected = scanRect(rect, pixels.width, pixels.height);
      styleController?.abort();
      styleGeneration++;
      styleAnchor = null;
      replacement.value = text;
      original.textContent = text ? `Распознано: ${text}` : 'Выделенная область';
      paper.value = scanBackground(pixels, selected);
      size.value = Math.min(
        100,
        Math.max(
          1,
          Math.round(
            (((selected.y1 - selected.y0 - 4) * prepared.heightPt) / pixels.height / 0.75) * 2,
          ) / 2,
        ),
      );
      highlight.hidden = false;
      position(highlight, selected);
      if (autoStyle.checked) automaticStyle().catch(fail);
      else {
        save.disabled = false;
        schedulePreview();
      }
    } catch (error) {
      fail(error);
    }
  }
  function selectWord(index) {
    const word = prepared?.result.words[index];
    if (!word?.bbox) return;
    const b = word.bbox;
    selectBox({ x0: b.x0 - 2, y0: b.y0 - 2, x1: b.x1 + 2, y1: b.y1 + 2 }, word.text);
    words.value = String(index);
  }
  function filterWords() {
    const query = filter.value.toLocaleLowerCase();
    words.replaceChildren(
      ...(prepared?.result.words || [])
        .map((word, index) => ({ word, index }))
        .filter(({ word }) => word.text.toLocaleLowerCase().includes(query))
        .slice(0, 200)
        .map(({ word, index }) => el('option', { value: index }, `${index + 1}. ${word.text}`)),
    );
  }
  filter.oninput = filterWords;
  words.onchange = () => selectWord(Number(words.value));
  async function automaticStyle() {
    if (!pixels || !selected || working) return;
    styleController?.abort();
    const request = ++styleGeneration;
    const own = (styleController = new AbortController());
    matching = true;
    save.disabled = true;
    previewController?.abort();
    clearTimeout(timer);
    styleStatus.textContent = 'Сравниваю шрифты с исходной надписью…';
    try {
      const style = await matchScanStyle(pixels, prepared.result, selected, prepared.heightPt, {
        signal: own.signal,
      });
      if (own.signal.aborted || request !== styleGeneration || !dialog.open) return;
      if (style) {
        fontFamily.value = style.family;
        size.value = Math.max(1, Math.min(300, Math.round(style.sizePt * 100) / 100));
        bold.checked = style.variant.startsWith('bold');
        italic.checked = style.variant.toLowerCase().includes('italic');
        ink.value = style.hex;
        paper.value = style.paper;
        stretch.value = Math.round(style.scaleX * 100);
        spacing.value = Math.round(style.lineHeight * 100) / 100;
        styleAnchor = style.anchor;
        styleStatus.textContent = `Близкий шрифт: ${SCAN_FONTS[style.family].label}. Размер, цвет, ширина букв и линия текста подобраны по оригиналу.${style.strongMatch ? '' : ' Совпадение приблизительное — проверьте предпросмотр.'}`;
      } else
        styleStatus.textContent = 'Не удалось подобрать оформление. Настройте параметры вручную.';
    } catch (error) {
      if (!own.signal.aborted) {
        styleStatus.textContent = 'Автоподбор недоступен. Можно выбрать параметры вручную.';
        fail(error);
      }
    } finally {
      if (request === styleGeneration) {
        matching = false;
        save.disabled = !selected;
        schedulePreview();
      }
    }
  }
  const manualStyle = () => {
    autoStyle.checked = false;
    styleGeneration++;
    styleController?.abort();
    matching = false;
    save.disabled = !selected;
    styleStatus.textContent =
      'Ручные параметры. Включите автоподбор, чтобы снова взять оформление оригинала.';
    schedulePreview();
  };
  for (const control of [size, ink, paper, bold, italic, fontFamily, stretch, spacing])
    control.addEventListener('input', manualStyle);
  for (const control of [replacement, fit]) control.addEventListener('input', schedulePreview);
  autoStyle.oninput = () => {
    if (autoStyle.checked) automaticStyle().catch(fail);
    else manualStyle();
  };
  function point(event) {
    const box = stage.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * pixels.width,
      y: ((event.clientY - box.top) / box.height) * pixels.height,
    };
  }
  stage.onpointerdown = (event) => {
    if (event.button !== 0 || !pixels || working) return;
    dragging = {
      id: event.pointerId,
      start: point(event),
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
    };
  };
  stage.onpointermove = (event) => {
    if (!dragging || dragging.id !== event.pointerId) return;
    const end = point(event);
    if (Math.hypot(event.clientX - dragging.clientX, event.clientY - dragging.clientY) > 6) {
      dragging.moved = true;
      stage.setPointerCapture(event.pointerId);
      highlight.hidden = false;
      position(highlight, {
        x0: Math.min(dragging.start.x, end.x),
        y0: Math.min(dragging.start.y, end.y),
        x1: Math.max(dragging.start.x, end.x),
        y1: Math.max(dragging.start.y, end.y),
      });
    }
  };
  stage.onpointerup = (event) => {
    if (!dragging || dragging.id !== event.pointerId) return;
    const { start, moved } = dragging;
    dragging = null;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    if (!moved) return;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    const end = point(event);
    const box = {
      x0: Math.min(start.x, end.x),
      y0: Math.min(start.y, end.y),
      x1: Math.max(start.x, end.x),
      y1: Math.max(start.y, end.y),
    };
    const lines = (prepared.result.lines || [])
      .map((line) =>
        line.words
          .filter((word) => overlapsScanRect(word.bbox, box))
          .map((word) => word.text)
          .join(' '),
      )
      .filter(Boolean);
    const text = lines.length
      ? lines.join('\n')
      : prepared.result.words
          .filter((word) => overlapsScanRect(word.bbox, box))
          .map((word) => word.text)
          .join(' ');
    selectBox(box, text);
  };
  stage.onpointercancel = () => (dragging = null);
  const recognize = button('Распознать страницу', null, () => start().catch(fail));
  const save = button(
    'Заменить на странице',
    null,
    async () => {
      if (working || matching) return;
      working = true;
      clearTimeout(timer);
      previewController?.abort();
      try {
        await apply(dialog, await makeData());
      } catch (error) {
        fail(error);
      } finally {
        working = false;
      }
    },
    'btn primary',
    { disabled: true },
  );
  const dialog = modal(
    `Редактировать скан — страница ${pageNumber}`,
    el(
      'div',
      { class: 'stack' },
      el(
        'p',
        {},
        'Нажмите на слово или протяните рамку вокруг фразы. Введите замену и проверьте предварительный результат.',
      ),
      el('div', { class: 'scan-edit-toolbar' }, language, recognize),
      status,
      progress,
      el(
        'div',
        { class: 'scan-edit-layout' },
        el('div', { class: 'scan-edit-scroll' }, stage),
        el(
          'div',
          { class: 'stack scan-edit-controls' },
          filter,
          words,
          original,
          field('Новый текст', replacement),
          check('Автоматически как в оригинале', autoStyle),
          styleStatus,
          field('Шрифт', fontFamily),
          field('Размер текста, пт', size),
          el('div', { class: 'field-grid' }, field('Цвет текста', ink), field('Цвет фона', paper)),
          check('Полужирный', bold),
          check('Курсив', italic),
          field('Ширина букв, %', stretch),
          field('Интервал строк', spacing),
          check('Подобрать размер под область', fit),
          el(
            'p',
            { class: 'muted' },
            'Для удаления оставьте новый текст пустым. Если замена длиннее исходной надписи, размер уменьшается, чтобы текст поместился. Для сохранения исходного размера выделите область шире.',
          ),
        ),
      ),
      el(
        'p',
        { class: 'muted' },
        'При замене страница становится изображением с новым редактируемым текстом. Её прежние пометки и ссылки сохранят внешний вид, но перестанут быть отдельными объектами. Ошибки распознавания можно исправить перед заменой. Отмена изменения: ⌘Z.',
      ),
    ),
    [button('Отмена', null, () => dialog.close()), save],
    { signal },
  );
  dialog.classList.add('scan-edit-dialog');
  dialog.addEventListener(
    'close',
    () => {
      controller.abort();
      styleController?.abort();
      previewController?.abort();
      clearTimeout(timer);
      generation++;
      canvas.width = canvas.height = 0;
    },
    { once: true },
  );
  async function start() {
    if (working || controller.signal.aborted) return;
    working = true;
    styleGeneration++;
    styleController?.abort();
    styleAnchor = null;
    matching = false;
    generation++;
    clearTimeout(timer);
    previewController?.abort();
    recognize.disabled = language.disabled = true;
    save.disabled = true;
    prepared = pixels = selected = null;
    words.replaceChildren();
    hits.replaceChildren();
    highlight.hidden = true;
    progress.hidden = false;
    progress.value = 0;
    status.textContent = 'Распознаю текст на этой странице…';
    try {
      const result = await prepare({
        lang: language.value,
        signal: controller.signal,
        onProgress: (value) => (progress.value = value),
      });
      if (!dialog.open || controller.signal.aborted) return;
      await paint(result.picture);
      if (!dialog.open) return;
      prepared = result;
      pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      if (pixels.width !== result.result.width || pixels.height !== result.result.height)
        throw new Error('Размер страницы изменился. Распознайте её заново.');
      result.result.words.slice(0, 3000).forEach((word, index) => {
        if (!word.bbox) return;
        const hit = button(
          `Изменить: ${word.text} (${index + 1})`,
          null,
          () => {
            if (!suppressClick) selectWord(index);
          },
          'scan-edit-hit',
        );
        position(hit, word.bbox);
        hits.append(hit);
      });
      filterWords();
      status.textContent = `Распознано слов: ${result.result.words.length}. Выберите слово или выделите область.`;
    } finally {
      working = false;
      recognize.disabled = language.disabled = false;
      progress.hidden = true;
    }
  }
  start().catch(fail);
  return dialog;
}
