import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash,randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const resources=fileURLToPath(new URL('./',import.meta.url));
const owned=stat=>typeof process.getuid!=='function'||stat.uid===process.getuid();
const applicationData=()=>process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming');
const alive=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch{return false;}};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function launch({resourceDir=resources,stateDir,noOpen=false,opener,startupTimeoutMs=9500}={}){
 const deadline=Date.now()+Math.max(100,Math.min(9500,startupTimeoutMs));
 resourceDir=await fs.realpath(resourceDir);
 const identity=createHash('sha256').update(resourceDir).update(process.versions.node);
 for(const file of ['site/index.html','launch.mjs','server.mjs'])identity.update(await fs.readFile(path.join(resourceDir,file)));
 const version=identity.digest('hex').slice(0,20);
 stateDir??=process.env.EVERYTHINGPDF_STATE_DIR||path.join(applicationData(),'Everything PDF','Standalone',version);
 await fs.mkdir(stateDir,{recursive:true,mode:0o700});const stat=await fs.lstat(stateDir);if(!stat.isDirectory()||stat.isSymbolicLink()||!owned(stat))throw new Error('Unsafe application state directory.');await fs.chmod(stateDir,0o700);
 const stateFile=path.join(stateDir,'state.json'),lock=path.join(stateDir,'launch.lock');
 const existing=async()=>{
  try{
   const st=await fs.lstat(stateFile);if(!st.isFile()||st.isSymbolicLink()||!owned(st))return null;
   const s=JSON.parse(await fs.readFile(stateFile,'utf8')),u=new URL(s.url);
   if(u.hostname!=='127.0.0.1'||u.protocol!=='http:'||!/^\/[A-Za-z0-9_-]{43}\/$/.test(u.pathname)||!alive(s.pid)||s.token!==u.pathname.slice(1,-1))return null;
   const r=await fetch(new URL('__health',s.url),{signal:AbortSignal.timeout(Math.max(1,Math.min(600,deadline-Date.now())))});if(!r.ok)return null;const info=await r.json();return info.app==='everything-pdf-standalone-v1'&&info.pid===s.pid?s:null;
  }catch{return null;}
 };
 const open=async state=>{
  if(!noOpen){
   if(opener)await opener(state.url);
   else try{await openDefaultBrowser(state.url);}catch(error){throw new Error(error.message+'\n'+state.url,{cause:error});}
  }
  return state.url;
 };
 let state=await existing();if(state)return open(state);
 const owner=randomBytes(16).toString('hex');let claimed=false;
 while(Date.now()<deadline){
  try{await fs.mkdir(lock,{mode:0o700});claimed=true;await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,owner}),{mode:0o600,flag:'wx'});break;}
  catch(error){if(error.code!=='EEXIST')throw error;
   state=await existing();if(state)return open(state);
   try{
    const st=await fs.lstat(lock);
    if(!st.isDirectory()||st.isSymbolicLink()||!owned(st))throw new Error('Unsafe launch lock.');
    let metadata;try{metadata=JSON.parse(await fs.readFile(path.join(lock,'owner.json'),'utf8'));}catch{}
    // A launch can crash between mkdir and the owner write. Do not leave an
    // empty or malformed lock permanently blocking every future launch.
    if(Date.now()-st.mtimeMs>2000&&!alive(metadata?.pid))await fs.rm(lock,{recursive:true,force:true});
   }catch(e){if(e.message==='Unsafe launch lock.')throw e;}
   await sleep(80);
  }
 }
 if(!claimed)throw new Error('Everything PDF is still starting. Try opening it again.');
 let child;
 try{
  state=await existing();if(state)return await open(state);
  const logPath=path.join(stateDir,'server.log');try{if((await fs.stat(logPath)).size>1024*1024)await fs.rename(logPath,logPath+'.previous');}catch{}
  const log=await fs.open(logPath,'a',0o600);
  try{child=spawn(process.execPath,[path.join(resourceDir,'server.mjs')],{detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd],env:{...process.env,EVERYTHINGPDF_STATE_DIR:stateDir}});child.on('error',()=>{});child.unref();}finally{await log.close();}
  while(Date.now()<deadline){state=await existing();if(state)return await open(state);if(child.exitCode!==null)break;await sleep(80);}
  child.kill('SIGTERM');throw new Error(`Everything PDF could not start. Details: ${logPath}`);
 }finally{
  try{const metadata=JSON.parse(await fs.readFile(path.join(lock,'owner.json'),'utf8'));if(metadata.owner===owner)await fs.rm(lock,{recursive:true,force:true});}catch{}
 }
}
export function openDefaultBrowser(url,{spawnProcess=spawn,environment=process.env}={}){
 const parsed=new URL(url);
 if(parsed.protocol!=='http:'||parsed.hostname!=='127.0.0.1'||!/^\/[A-Za-z0-9_-]{43}\/$/.test(parsed.pathname)||parsed.username||parsed.password||parsed.search||parsed.hash)
  throw new Error('Refusing to open an unexpected application URL.');
 const powershell=path.win32.join(environment.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{
  // The URL is data in an environment variable, never PowerShell source text.
  const child=spawnProcess(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
   "$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:EVERYTHINGPDF_OPEN_URL"],
   {windowsHide:true,shell:false,stdio:'ignore',env:{...environment,EVERYTHINGPDF_OPEN_URL:url}});
  child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('The default browser could not be opened. Copy the printed local URL into your browser.')));
 });
}
// Node canonicalizes module URLs, while argv may still contain a junction/alias.
if(process.argv[1]&&(await fs.realpath(process.argv[1]).catch(()=>null))===(await fs.realpath(fileURLToPath(import.meta.url)))){
 try{console.log(await launch({noOpen:process.argv.includes('--no-open')||process.env.EVERYTHINGPDF_NO_OPEN==='1'}));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
