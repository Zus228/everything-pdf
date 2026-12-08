# Standalone macOS packaging

The downloaded application needs no separate Node.js installation. The following dependencies are for rebuilding only: macOS, Python 3, Xcode command-line tools, Node.js 24 and npm.

The repository root contains the adapted AGPL editor source. This directory contains the macOS launcher, server and packaging code. The upstream editor link is recorded in the root package.json.

```sh
# From the repository root
npm ci
npm run build
cd desktop/macos
python3 build.py --site ../../dist --output build
python3 package.py --build build --source ../.. --output archives
```

The build downloads the official Node.js 24.22.3 Apple Silicon and Intel archives over HTTPS, verifies their pinned SHA-256 checksums, and bundles only each runtime executable plus its complete license notice. Both executables depend only on macOS system libraries. The universal Mach-O launcher uses the matching runtime relative to its own bundle; no PATH, Homebrew or global Node is required. macOS 13.5 is the minimum.

`build.py` applies an ad-hoc outer bundle signature. This is NOT Developer ID signing or Apple notarization. Production notarization would require the owner's Apple developer credentials. Preserve existing official signatures on Node binaries. Package with Apple's `ditto -c -k --sequesterRsrc build everythingpdf-macos.zip`, extract with `ditto -x -k`, then run `codesign --verify --deep --strict` on the extracted .app. Do not strip quarantine or weaken Gatekeeper.

The launcher/server source is distributed under AGPL-3.0-only, matching the editor. Node.js and dependencies retain their licenses.
