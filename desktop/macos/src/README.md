# Everything PDF standalone launcher

License: AGPL-3.0-only, see LICENSE. These are the local launcher/server sources for the self-contained macOS package. The original Desktop application is not modified.

Expected bundle layout:

- Contents/MacOS/EverythingPDF: universal native launcher supplied by the package build.
- Contents/Resources/runtime/darwin-arm64/bin/node: bundled official Node.js runtime for Apple Silicon.
- Contents/Resources/runtime/darwin-x64/bin/node: bundled official Node.js runtime for Intel.
- Contents/Resources/launch.mjs and server.mjs: these sources.
- Contents/Resources/site/: the complete adapted Everything PDF web build.

The native launcher selects the bundled architecture and executes launch.mjs. No Homebrew, PATH lookup, globally installed Node, or Python is needed to run the packaged app. Node.js 24.22.3 requires macOS 13.5 or newer. The native launcher also provides `--show-error MESSAGE` to show post-launch errors; the JavaScript launcher passes the message as a separate argument without shell interpolation.

The HTTP service binds only 127.0.0.1 on an OS-assigned free port. A random 256-bit path token scopes every request. The default browser opens the local app URL. Reopening the app reuses the active instance for the same resource path, launcher/server/web build and runtime version. Launch coordination and state are kept in a private 0700 Application Support directory; state uses mode 0600. Stale crashed startup locks recover after a grace period.

The server only reads static application resources. It does not receive or save user documents. POST is accepted only for an empty heartbeat. Paths, symlinks, Host and Origin are checked; responses have fixed MIME types, nosniff, no-store, a local-only CSP and no-referrer. OCR gzip models are sent without Content-Encoding because Tesseract decompresses them itself.

The trusted local index adds a 30-second heartbeat, including visibility/pageshow notifications. An active page keeps the service alive while editing. When no page or application request has refreshed it for 30 minutes, the service stops and removes its matching state. The idle counter is monotonic, avoiding wall-clock adjustments. Startup is bounded to roughly 10 seconds; errors go to stderr and the native alert, with server diagnostics in the private state directory.

Headless verification (does not open the user's browser):

```sh
node --test test.mjs
```

The test command can use either bundled Node executable. It checks loopback/free-port behavior, token protection, traversal and symlink rejection, methods/headers, MIME, heartbeat/idle cleanup, concurrent/repeated opens, stale empty/malformed lock recovery and preserving a live launch lock. Temporary fixtures contain synthetic text only.

For a packaged app smoke test, execute its native launcher with `--no-open`, or set `EVERYTHINGPDF_NO_OPEN=1`. It prints the localhost URL. `EVERYTHINGPDF_STATE_DIR` selects an isolated test state directory. `EVERYTHINGPDF_IDLE_MS` shortens service idle time for tests. The exported launch function also accepts an injected opener, so tests never invoke the browser. Production default opening uses /usr/bin/open.

Rebuild by copying these files and the web build into the resource layout above, adding the verified official Node runtimes, compiling the package's universal native launcher, and signing/packaging according to the native build instructions supplied alongside it. Web editor corresponding source and licenses are distributed in the separate source archive.
