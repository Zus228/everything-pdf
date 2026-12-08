from pathlib import Path
import argparse,hashlib,json,subprocess,zipfile
root=Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('--build',type=Path,required=True)
p.add_argument('--source',type=Path,default=root.parent/'pdf-editor')
p.add_argument('--output',type=Path,default=root/'archives')
args=p.parse_args()
source=args.source
out=args.output
out.mkdir(parents=True,exist_ok=True)
mac=out/'everythingpdf-macos.zip'
if mac.exists(): mac.unlink()
subprocess.run(['/usr/bin/ditto','-c','-k','--sequesterRsrc',str(args.build),str(mac)],check=True)
source_zip=out/'everythingpdf-source.zip'
with zipfile.ZipFile(source_zip,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
 z.writestr('README.txt','Everything PDF 1.1 — соответствующие исходники\n\npdf-editor/ — адаптированный редактор, инструкции сборки и AGPL-3.0-only.\nmacos-standalone/ — автономный запуск macOS, локальный сервер, сборка и проверенные SHA-256 встроенного Node.js. Для сборки см. macos-standalone/README-build.md.\n\nПапка pdf-editor/original-source/ хранит также исторический снимок исходного приложения с рабочего стола; текущая версия для скачивания использует адаптированный редактор и новый автономный запуск.\n')
 for f in sorted(source.rglob('*')):
  rel=f.relative_to(source)
  if any(x in {'node_modules','dist','.git','.DS_Store'} for x in rel.parts):continue
  if f.is_file() and not f.is_symlink():z.write(f,str(Path('pdf-editor')/rel))
 for name in ['launcher.c','build.py','package.py','README-user.txt','README-build.md','AppIcon.icns','runtime-verification.json']:
  z.write(root/name,str(Path('macos-standalone')/name))
 for f in sorted((root/'src').rglob('*')):
  if f.is_file() and not f.is_symlink():z.write(f,str(Path('macos-standalone/src')/f.relative_to(root/'src')))
 z.write(source/'LICENSE','macos-standalone/LICENSE')
 for name in ['SHASUMS256.txt']:
  z.write(root/'downloads'/name,str(Path('macos-standalone/downloads')/name))
for f in [mac,source_zip]:
 with zipfile.ZipFile(f) as z:assert z.testzip() is None
manifest=json.loads((out/'manifest.json').read_text()) if (out/'manifest.json').exists() else {}
for f in [mac,source_zip]:manifest[f.name]={'bytes':f.stat().st_size,'sha256':hashlib.sha256(f.read_bytes()).hexdigest()}
(out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
(out/'README-macos.txt').write_text((root/'README-user.txt').read_text())
print(json.dumps(manifest,indent=2))
