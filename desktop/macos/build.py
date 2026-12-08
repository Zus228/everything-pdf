"""Build a self-contained macOS app; build tools are NOT needed by its users."""
import argparse, hashlib, json, os, pathlib, plistlib, shutil, subprocess, tarfile, urllib.request

HERE = pathlib.Path(__file__).resolve().parent
VERSION = '24.22.3'
SUMS = {'arm64': 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
        'x64': '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7'}
p = argparse.ArgumentParser()
p.add_argument('--site', type=pathlib.Path, default=HERE.parent / 'pdf-editor' / 'dist')
p.add_argument('--output', type=pathlib.Path, default=HERE / 'build')
p.add_argument('--icon', type=pathlib.Path, default=HERE / 'AppIcon.icns')
args = p.parse_args()
assert (args.site / 'index.html').is_file(), 'Build pdf-editor first: npm ci && npm run build'
assert not args.output.exists(), 'Choose a fresh output directory'
app = args.output / 'Everything PDF.app'
resources = app / 'Contents' / 'Resources'
macos = app / 'Contents' / 'MacOS'
resources.mkdir(parents=True)
macos.mkdir()
shutil.copytree(args.site, resources / 'site')
for name in ['launch.mjs', 'server.mjs']:
    shutil.copy2(HERE / 'src' / name, resources / name)
for arch, digest in SUMS.items():
    target = resources / 'runtime' / ('darwin-' + arch)
    (target / 'bin').mkdir(parents=True)
    archive = HERE / 'downloads' / f'node-v{VERSION}-darwin-{arch}.tar.gz'
    archive.parent.mkdir(exist_ok=True)
    if not archive.exists():
        with urllib.request.urlopen(f'https://nodejs.org/dist/v{VERSION}/{archive.name}') as response:
            archive.write_bytes(response.read())
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, 'Node archive checksum mismatch'
    with tarfile.open(archive) as t:
        for member, output in [('bin/node', target / 'bin' / 'node'), ('LICENSE', target / 'LICENSE')]:
            with t.extractfile(f'node-v{VERSION}-darwin-{arch}/' + member) as source:
                output.write_bytes(source.read())
    (target / 'bin' / 'node').chmod(0o755)
shutil.copy2(args.icon, resources / 'AppIcon.icns')
plist = {'CFBundleDisplayName': 'Everything PDF', 'CFBundleExecutable': 'EverythingPDF',
    'CFBundleIconFile': 'AppIcon', 'CFBundleIdentifier': 'local.shurapovert.everything-pdf',
    'CFBundleName': 'Everything PDF', 'CFBundlePackageType': 'APPL',
    'CFBundleShortVersionString': '1.1', 'CFBundleVersion': '2', 'LSMinimumSystemVersion': '13.5',
    'LSUIElement': True, 'NSHighResolutionCapable': True}
(app / 'Contents' / 'Info.plist').write_bytes(plistlib.dumps(plist))
subprocess.run(['/usr/bin/xcrun', 'clang', '-arch', 'arm64', '-arch', 'x86_64',
    '-mmacosx-version-min=13.5', '-Os', '-Wall', '-Wextra', '-framework', 'CoreFoundation',
    str(HERE / 'launcher.c'), '-o', str(macos / 'EverythingPDF')], check=True)
shutil.copy2(HERE / 'README-user.txt', args.output / 'README.txt')
# Finder/iCloud metadata can appear on newly created .app folders and prevents
# signing. Remove only these non-security attributes from this build output.
# Keep quarantine, provenance and all security settings intact.
for attribute in ['com.apple.FinderInfo', 'com.apple.ResourceFork']:
    subprocess.run(['/usr/bin/xattr', '-dr', attribute, str(app)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
subprocess.run(['/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', str(app)], check=True)
subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)], check=True)
print(json.dumps({'app': str(app.resolve()), 'bytes': sum(f.stat().st_size for f in app.rglob('*') if f.is_file())}))
