# Everything PDF — версия для Шураповерта

Это изменённая версия [PDF Editor проекта HeyPuter](https://github.com/HeyPuter/everything/tree/main/src/pdf), адаптированная для локальной работы и портала «Шураповёрт». Снимок адаптации: 16 ноября 2026 г. Подготовка репозитория и дополнение документации: 8 декабря 2026 г.

Лицензия приложения и адаптации: [AGPL-3.0-only](LICENSE). Условия сторонних компонентов сохранены в [уведомлениях](public/THIRD_PARTY_NOTICES.txt) и рядом со шрифтами. [Документация исходного редактора](README.upstream.md) и [лицензии движков](docs/ENGINE_AND_LICENSES.md).

## Сборка

Требуется Node.js 24 LTS (или Node 22.12+) и npm. В каталоге исходников:

```sh
npm ci
npm run build
```

Готовые файлы находятся в dist/. Для локального запуска готовой сборки:

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Открыть http://127.0.0.1:8080. Файл index.html следует открывать через локальный HTTP-сервер: ES modules и web workers не гарантированно работают по file://. Код не требует API-ключей, внешней регистрации или платных сервисов.

## Что изменено

- Удалено подключение Puter SDK и недоступные облачные действия. Документы обрабатываются на устройстве, без отправки в сторонние облака.
- Save / Ctrl+S скачивает готовый PDF. При выходе с изменениями предлагается скачать документ. Результат не загружается в портал автоматически.
- Отложенный пересчёт Fit width/Fit page после resize сохраняется во время парсинга/редактирования документа и выполняется после завершения операции.
- Настроена тёмная тема; стартовый экран объясняет локальный режим; боковые панели закрываются при переходе на узкий экран.
- PDF.js и OCR запускают workers через blob bootstrap для работы в iframe без allow-same-origin. Все дальнейшие файлы загружаются из защищённого URL этой же сборки.
- Удалён привязанный к исходному монорепозиторию dev-плагин Puter. Зависимости фиксирует package-lock.json.

## Встраивание в портал

Root ZIP — index.html, assets/, fonts/, pdfjs/, ocr/ и notices. Каждый asset должен сохранять относительный путь, отдавать корректный MIME и CORS Access-Control-Allow-Origin: null. Для .gz OCR: application/octet-stream без Content-Encoding (распаковку делает OCR).

Портал использует доверенную HTML-обёртку: исходный index.html помещается в escaped srcdoc внутреннего iframe, а первым элементом его head становится base с защищённым asset-prefix. Само приложение всегда изолируется sandbox атрибутом iframe без allow-same-origin. Обёртка отдаёт CSP без директивы sandbox: blob workers наследуют CSP документа и иначе блокируются флагом sandboxed-origin. Прямые asset HTML не должны исполняться вне такой обёртки. В LOCAL_MODE переходы приложения не переписывают history, чтобы поддерживать about:srcdoc; skip-link фокусирует локальный main.

Минимальный sandbox: allow-scripts allow-downloads. Для печати браузер может требовать allow-modals; fullscreen требует iframe allowfullscreen. PDF-ссылки, открывающие новое окно, ограничены sandbox, если allow-popups не разрешён.

CSP должен разрешать script-src для точного asset-prefix плюс blob:, inline bootstrap и wasm-unsafe-eval; worker-src blob:; connect-src для asset-prefix и blob:; img/font data: blob: и asset-prefix; style-src inline и asset-prefix; base-uri должен разрешать только asset-prefix. Внешние сети не нужны. Capability URL должен быть короткоживущим, привязанным к сессии и правам доступа; сервер обязан проверять права для каждого asset.

PDF — до 100 МБ согласно исходному редактору; количество и сложность страниц влияют на память браузера. OCR рус/eng работает на устройстве и может быть медленным на телефоне. Параметры редактора не сохраняются между запусками в opaque-origin iframe; файлы сохраняются кнопкой Download.


## Classic PDF worker and desktop wrappers

PDF.js uses a separate classic/IIFE worker and the supported PDFWorker({port}) API. The worker contains the official PDF.js 6.3.289 compatibility build, including language polyfills. It posts a startup handshake only after installing the PDF.js protocol. Startup and the maintained PDF.js fallback each have a 12-second timeout; failed workers are terminated. A ready worker is reused across document opens.

After building, run `npm run test:worker` for the native worker-thread protocol, PDF parsing, reopen, failed-import and timeout checks. Run `npx vitest run tests/ocr.test.js tests/scan-edit.test.js` for OCR and scanned-text replacement checks.

The included desktop directories hold the [macOS](desktop/macos/README-build.md) and [Windows](desktop/windows/README.md) wrapper/build sources for the adapted editor. This repository does not redistribute the older unmodified macOS app or claim to reproduce its binary.
