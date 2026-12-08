import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startServer} from './server.mjs';
import {launch,openDefaultBrowser} from './launch.mjs';
import {EventEmitter} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function fixture(t){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'everythingpdf-test-')),siteDir=path.join(base,'site'),stateDir=path.join(base,'state');
 await fs.mkdir(siteDir);await fs.writeFile(path.join(siteDir,'index.html'),'<!doctype html><html><head><title>Test</title></head><body>PDF fixture</body></html>');
 await fs.writeFile(path.join(siteDir,'app.js'),'console.log("fixture");');await fs.writeFile(path.join(siteDir,'model.gz'),Buffer.from([1,2,3]));
 await fs.writeFile(path.join(base,'private.txt'),'must not serve');await fs.symlink('../private.txt',path.join(siteDir,'escape.txt'));await fs.symlink('app.js',path.join(siteDir,'alias.js'));
 for(const file of ['launch.mjs','server.mjs'])await fs.copyFile(fileURLToPath(new URL(file,import.meta.url)),path.join(base,file));
 t.after(async()=>{try{const state=JSON.parse(await fs.readFile(path.join(stateDir,'state.json'),'utf8'));if(state.pid!==process.pid)process.kill(state.pid,'SIGTERM');await delay(120);}catch{}await fs.rm(base,{recursive:true,force:true});});
 return {base,siteDir,stateDir,resourceDir:base};
}
test('loopback static server scopes URLs, blocks traversal/symlinks/writes and injects heartbeat',async t=>{
 const f=await fixture(t),service=await startServer({...f,idleMs:60000});t.after(()=>service.close());
 const u=new URL(service.url);assert.equal(service.server.address().address,'127.0.0.1');assert.ok(u.port);
 const page=await fetch(service.url);assert.equal(page.status,200);assert.match(await page.text(),/__heartbeat/);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.equal(page.headers.get('cache-control'),'no-store');assert.equal(page.headers.get('x-content-type-options'),'nosniff');
 assert.equal((await fetch(new URL('/index.html',service.url))).status,404);
 for(const suffix of ['%2e%2e%2fprivate.txt','%252e%252e/private.txt','escape.txt','alias.js'])assert.equal((await fetch(service.url+suffix)).status,404,suffix);
 assert.equal((await fetch(service.url+'app.js',{method:'POST',body:'document'})).status,405);
 assert.equal((await fetch(service.url,{headers:{Origin:'https://example.invalid'}})).status,403);
 assert.equal(await new Promise((resolve,reject)=>{const req=http.get(service.url,{headers:{Host:'example.invalid'}},response=>{response.resume();resolve(response.statusCode);});req.on('error',reject);}),403);
 assert.equal((await fetch(service.url,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 const head=await fetch(service.url+'app.js',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');assert.ok(Number(head.headers.get('content-length'))>0);
 const model=await fetch(service.url+'model.gz');assert.equal(model.headers.get('content-type'),'application/octet-stream');assert.equal(model.headers.get('content-encoding'),null);
 assert.equal((await fetch(service.url+'__heartbeat',{method:'POST',body:'document'})).status,413);
 if(process.platform!=='win32')assert.equal((await fs.stat(path.join(f.stateDir,'state.json'))).mode&0o777,0o600);
 // Avoid fixture cleanup sending SIGTERM to this test process.
 await service.close();
});
test('heartbeat keeps an open page alive and an idle service cleans up',async t=>{
 const f=await fixture(t),service=await startServer({...f,idleMs:250});t.after(()=>service.close());
 for(let i=0;i<5;i++){await delay(100);assert.equal((await fetch(service.url+'__heartbeat',{method:'POST'})).status,204);}
 assert.equal(service.server.listening,true);await delay(450);assert.equal(service.server.listening,false);await assert.rejects(fs.stat(path.join(f.stateDir,'state.json')),/ENOENT/);
});
test('concurrent launches and repeated opens reuse one process without invoking a browser',async t=>{
 const f=await fixture(t),urls=await Promise.all(Array.from({length:6},()=>launch({...f,noOpen:true})));
 assert.equal(new Set(urls).size,1);const state=JSON.parse(await fs.readFile(path.join(f.stateDir,'state.json'),'utf8'));assert.notEqual(state.pid,process.pid);
 const opened=[];assert.equal(await launch({...f,opener:async url=>opened.push(url)}),urls[0]);assert.deepEqual(opened,[urls[0]]);
 if(process.platform!=='win32')assert.equal((await fs.stat(f.stateDir)).mode&0o777,0o700);await assert.rejects(fs.stat(path.join(f.stateDir,'launch.lock')),/ENOENT/);
});
test('CLI starts and reopens through a junction/alias with spaces, Unicode and exclamation mark',async t=>{
 const f=await fixture(t),alias=path.join(f.base,'Алиас папки !');
 await fs.symlink(f.base,alias,'junction');
 const run=()=>promisify(execFile)(process.execPath,[path.join(alias,'launch.mjs')],{
  env:{...process.env,EVERYTHINGPDF_NO_OPEN:'1',EVERYTHINGPDF_STATE_DIR:f.stateDir},timeout:10000,windowsHide:true
 });
 const first=await run(),url=first.stdout.trim();
 assert.equal(first.stderr,'');assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/);
 assert.equal((await fetch(url)).status,200);
 const state=JSON.parse(await fs.readFile(path.join(f.stateDir,'state.json'),'utf8'));
 assert.equal(state.url,url);assert.notEqual(state.pid,process.pid);
 const reopened=await run();assert.equal(reopened.stderr,'');assert.equal(reopened.stdout.trim(),url);
});
for(const malformed of [false,true])test(`recovers a crashed ${malformed?'malformed':'empty'} launch lock`,async t=>{
 const f=await fixture(t),lock=path.join(f.stateDir,'launch.lock');await fs.mkdir(lock,{recursive:true});
 if(malformed)await fs.writeFile(path.join(lock,'owner.json'),'broken json');const old=new Date(Date.now()-10000);await fs.utimes(lock,old,old);
 assert.match(await launch({...f,noOpen:true}),/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/);
});
test('does not steal a lock held by a live launcher',async t=>{
 const f=await fixture(t),lock=path.join(f.stateDir,'launch.lock');await fs.mkdir(lock,{recursive:true});await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,owner:'live'}));const old=new Date(Date.now()-10000);await fs.utimes(lock,old,old);
 await assert.rejects(launch({...f,noOpen:true,startupTimeoutMs:180}),/still starting/);assert.equal(JSON.parse(await fs.readFile(path.join(lock,'owner.json'),'utf8')).owner,'live');
});

test('Windows browser opener passes only a validated local URL as environment data',async()=>{
 const url='http://127.0.0.1:32145/'+ 'a'.repeat(43)+'/';let call;
 const fakeSpawn=(...args)=>{call=args;const child=new EventEmitter();queueMicrotask(()=>child.emit('exit',0));return child;};
 await openDefaultBrowser(url,{spawnProcess:fakeSpawn,environment:{SystemRoot:'C:\\Windows'}});
 assert.equal(call[0],'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 assert.deepEqual(call[1].slice(0,4),['-NoLogo','-NoProfile','-NonInteractive','-Command']);
 assert.equal(call[1].some(arg=>/executionpolicy/i.test(arg)),false);
 assert.equal(call[1].at(-1).includes(url),false);
 assert.equal(call[2].env.EVERYTHINGPDF_OPEN_URL,url);assert.equal(call[2].shell,false);assert.equal(call[2].windowsHide,true);
 for(const bad of ['https://example.com/','http://localhost:1234/'+ 'a'.repeat(43)+'/',url+'?x=1',url+'#fragment'])assert.throws(()=>openDefaultBrowser(bad,{spawnProcess:fakeSpawn}),/unexpected/);
});
test('browser startup failure is surfaced without shell interpolation',async()=>{
 const url='http://127.0.0.1:32145/'+ 'a'.repeat(43)+'/';
 await assert.rejects(openDefaultBrowser(url,{spawnProcess:()=>{const child=new EventEmitter();queueMicrotask(()=>child.emit('exit',1));return child;},environment:{SystemRoot:'C:\\Windows'}}),/could not be opened/);
});
