# Everything PDF for Windows — portable package

1. Extract the entire ZIP to a folder on your computer.
2. Double-click **Start Everything PDF.cmd**.
3. Everything PDF opens in your default browser. No Node.js, Python, Homebrew or additional application installation is needed.

Keep the folder contents together. Starting files directly from the ZIP preview is unsupported. The package includes official Node.js 24.22.3 runtimes for Windows x64 and Windows ARM64; the launcher chooses the native architecture reported by Windows. 32-bit Windows is unsupported. The launcher uses built-in Windows PowerShell to open the default browser, without changing execution policy or running a downloaded PowerShell script. If opening the browser fails, the local URL is printed for copying manually. The console pauses on startup errors so their message remains visible.

The browser handles PDF documents locally. The local server only reads the included application resources; it does not receive or save user documents. Use the editor's Download button to save the result. The editor supports PDFs up to 100 MB; OCR and large files depend on your computer's memory and speed.

The server binds only 127.0.0.1 on an automatically chosen free port and uses an unpredictable per-run URL path. Reopening the launcher reuses the active instance. State and diagnostics live under `%APPDATA%\Everything PDF\Standalone\`, inheriting the Windows user profile's access controls. The static server rejects invalid Host/Origin, path traversal, symlinks and document uploads. It adds a heartbeat so an actively open page keeps working. After 30 minutes without a page heartbeat or application request, the service stops. Closing the small launcher console does not interrupt an already-started PDF session.

## Verification status

The shared JavaScript launcher/server behavior was exercised in headless tests on macOS, including repeated/concurrent launches, startup-lock recovery, URL/path protection and idle cleanup. PowerShell command construction and architecture selection received static checks. **The package has not been executed on a native Windows computer in this session.** Windows browser registration, PowerShell policy restrictions, SmartScreen and antivirus behavior therefore remain unverified. No signing or SmartScreen approval is claimed.

## Source and rebuild

License: AGPL-3.0-only; see LICENSE. The web editor has its own included dependency notices and corresponding source archive. This directory contains the Windows wrapper's complete JavaScript and batch sources.

Expected extracted layout:

```
Start Everything PDF.cmd
launch.mjs
server.mjs
site/                    # exact adapted Everything PDF web package
runtime/win-x64/node.exe
runtime/win-arm64/node.exe
```

Rebuild by preserving the `.cmd` file's ASCII/CRLF text, copying these files and the exact adapted web build, and adding the verified official Windows Node.js runtime distributions and their licenses. The .cmd file clears external Node configuration variables and never forwards dropped files as shell arguments. The executable paths are relative to the launcher, so global PATH installations are not used.

Headless source checks:

```sh
node --test test.mjs
```

Tests use an injected opener and synthetic fixtures; they do not open the user's browser. For a packaged launcher smoke test, set `EVERYTHINGPDF_NO_OPEN=1`: the launcher prints the localhost URL instead of opening it. `EVERYTHINGPDF_STATE_DIR` selects an isolated state directory, and `EVERYTHINGPDF_IDLE_MS` can shorten idle lifetime for testing. The direct JavaScript entry also accepts `--no-open`.
