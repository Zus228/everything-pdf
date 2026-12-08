import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MIME={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.wasm':'application/wasm','.gz':'application/octet-stream','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.svg':'image/svg+xml','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.otf':'font/otf','.txt':'text/plain; charset=utf-8','.pdf':'application/pdf','.bcmap':'application/octet-stream'};
export async function startServer({siteDir,stateDir,idleMs=30*60*1000,onClose=()=>{}}){
 const root=await fsp.realpath(siteDir), token=randomBytes(32).toString('base64url'), prefix=`/${token}/`;
 let lastActive=performance.now(),origin,url,closing=false;
 const activity=()=>{lastActive=performance.now();};
 const close=async()=>{
  if(closing)return;closing=true;clearInterval(timer);
  server.close();server.closeAllConnections();
  try{const state=JSON.parse(await fsp.readFile(path.join(stateDir,'state.json'),'utf8'));if(state.token===token)await fsp.unlink(path.join(stateDir,'state.json'));}catch{}
  onClose();
 };
 const server=http.createServer(async(req,res)=>{
  const fail=(status)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end(http.STATUS_CODES[status]);};
  try{
   if(req.headers.host!==new URL(origin).host || (req.headers.origin&&req.headers.origin!==origin)||req.headers['sec-fetch-site']==='cross-site')return fail(403);
   const raw=(req.url||'').split('?')[0];
   if(!raw.startsWith(prefix))return fail(404);
   let relative;try{relative=decodeURIComponent(raw.slice(prefix.length));}catch{return fail(400);}
   if(relative==='__health'){
    if(req.method!=='GET')return fail(405);activity();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({app:'everything-pdf-standalone-v1',pid:process.pid}));
   }
   if(relative==='__heartbeat'){
    if(!['GET','POST'].includes(req.method))return fail(405);
    if(Number(req.headers['content-length']||0)>0||req.headers['transfer-encoding'])return fail(413);
    activity();res.writeHead(204,{'Cache-Control':'no-store'});return res.end();
   }
   if(!['GET','HEAD'].includes(req.method))return fail(405);
   if(!relative||relative.endsWith('/'))relative+='index.html';
   if(/[\\\x00-\x1f\x7f:%?#]/.test(relative)||relative.split('/').some(x=>!x||x==='.'||x==='..'))return fail(404);
   const candidate=path.join(root,relative),real=await fsp.realpath(candidate);
   if(!real.startsWith(root+path.sep))return fail(404);
   // Reject symlinks, including directory symlinks, rather than serving aliases.
   let current=root;for(const part of relative.split('/')){current=path.join(current,part);if((await fsp.lstat(current)).isSymbolicLink())return fail(404);}
   const handle=await fsp.open(candidate,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
   const stat=await handle.stat();if(!stat.isFile()){await handle.close();return fail(404);}
   const type=MIME[path.extname(relative).toLowerCase()]||'application/octet-stream';
   res.setHeader('Content-Type',type);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cross-Origin-Resource-Policy','same-origin');
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' blob: 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'");
   activity();
   if(relative==='index.html'){
    const html=await handle.readFile('utf8');await handle.close();
    const heartbeat=`<script>(()=>{const u=${JSON.stringify(prefix+'__heartbeat')};const ping=()=>fetch(u,{method:'POST',cache:'no-store',credentials:'same-origin'}).catch(()=>{});ping();setInterval(ping,30000);addEventListener('pageshow',ping);document.addEventListener('visibilitychange',ping);})();</script>`;
    const body=html.replace(/<head(?:\s[^>]*)?>/i,m=>m+heartbeat);
    res.setHeader('Content-Length',Buffer.byteLength(body));return res.end(req.method==='HEAD'?undefined:body);
   }
   res.setHeader('Content-Length',stat.size);
   if(req.method==='HEAD'){await handle.close();return res.end();}
   const stream=handle.createReadStream();stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  }catch(error){if(!res.headersSent)fail(['ENOENT','ENOTDIR','ELOOP'].includes(error.code)?404:500);else res.destroy();}
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=3000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 origin=`http://127.0.0.1:${server.address().port}`;url=origin+prefix;
 await fsp.mkdir(stateDir,{recursive:true,mode:0o700});
 const temporary=path.join(stateDir,`state-${process.pid}-${token.slice(0,8)}.tmp`);
 await fsp.writeFile(temporary,JSON.stringify({token,url,pid:process.pid,createdAt:Date.now()}),{mode:0o600,flag:'wx'});await fsp.rename(temporary,path.join(stateDir,'state.json'));
 const timer=setInterval(()=>{if(performance.now()-lastActive>idleMs)close();},Math.min(30000,Math.max(50,idleMs/4)));timer.unref();
 return {url,token,server,close};
}
// Node canonicalizes module URLs, while argv may still contain a junction/alias.
if(process.argv[1]&&(await fsp.realpath(process.argv[1]).catch(()=>null))===(await fsp.realpath(fileURLToPath(import.meta.url)))){
 const stateDir=process.env.EVERYTHINGPDF_STATE_DIR;if(!stateDir)throw new Error('Missing private application state directory.');
 const service=await startServer({siteDir:fileURLToPath(new URL('./site/',import.meta.url)),stateDir,idleMs:Number(process.env.EVERYTHINGPDF_IDLE_MS)||30*60*1000});
 process.once('SIGTERM',()=>service.close());process.once('SIGINT',()=>service.close());
}
