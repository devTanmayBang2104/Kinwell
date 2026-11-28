import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {handleApi,scheduledCare} from './api.js';

const project=fileURLToPath(new URL('../',import.meta.url));
const dataPath=process.env.KINWELL_DATA||path.join(project,'.kinwell');
await mkdir(dataPath,{recursive:true});
const db=new DatabaseSync(path.join(dataPath,'care.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
db.exec(await readFile(path.join(project,'db','engine.sql'),'utf8'));
db.exec(await readFile(path.join(project,'db','access.sql'),'utf8'));
db.exec(await readFile(path.join(project,'db','push.sql'),'utf8'));
class Statement{
  constructor(sql,params=[]){this.sql=sql;this.params=params}
  bind(...params){return new Statement(this.sql,params)}
  first(col){const row=db.prepare(this.sql).get(...this.params);return Promise.resolve(col?row?.[col]??null:row??null)}
  execute(){
    const stmt=db.prepare(this.sql);let changes=0,results=[];
    if(/^\s*(SELECT|WITH|PRAGMA)/i.test(this.sql)||/\bRETURNING\b/i.test(this.sql)){results=stmt.all(...this.params);if(!/^\s*(SELECT|WITH|PRAGMA)/i.test(this.sql))changes=Number(db.prepare('SELECT changes() AS n').get().n)}
    else{changes=Number(stmt.run(...this.params).changes)}
    return {success:true,results,meta:{changes}};
  }
  all(){return Promise.resolve(this.execute())}run(){return Promise.resolve(this.execute())}
}
const DB={prepare:sql=>new Statement(sql),async batch(statements){
  db.exec('BEGIN IMMEDIATE');
  try{const out=statements.map(s=>s.execute());db.exec('COMMIT');return out}
  catch(error){db.exec('ROLLBACK');throw error}
}};
const photoPath=key=>path.join(dataPath,createHash('sha256').update(key).digest('hex')+'.photo');
const BUCKET={
  async put(key,body,options={}){const file=photoPath(key);const bytes=body instanceof ArrayBuffer?new Uint8Array(body):body instanceof Uint8Array?body:new Uint8Array(await new Response(body).arrayBuffer());await writeFile(file,bytes);await writeFile(file+'.json',JSON.stringify(options));return {key}},
  async get(key){try{const f=photoPath(key),meta=JSON.parse(await readFile(f+'.json','utf8')),bytes=await readFile(f);return {key,body:bytes,size:bytes.length,...meta,writeHttpMetadata(headers){Object.entries(meta.httpMetadata||{}).forEach(([k,v])=>headers.set(k==='contentType'?'Content-Type':k,v))},arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}}catch(err){if(err.code==='ENOENT')return null;throw err}},
};
const loginFile=path.join(dataPath,'caregiver-access.key');
let localSecret=process.env.KINWELL_LOGIN_SECRET;
if(!localSecret){
  try{await writeFile(loginFile,randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600})}catch(error){if(error.code!=='EEXIST')throw error}
  localSecret=(await readFile(loginFile,'utf8')).trim();
}
if(localSecret.length<24)throw Error('Kinwell requires a caregiver access key of at least 24 characters.');
const env={...process.env,DB,BUCKET,LOCAL_KINWELL:true,KINWELL_LOGIN_SECRET:localSecret};
const context={waitUntil(p){Promise.resolve(p).catch(err=>console.error('Background job failed:',err.name))}};
const port=Number(process.env.PORT||4317);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{
  try{
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)){res.writeHead(403).end();return}
    const url=new URL(req.url,'http://'+req.headers.host);
    if(url.origin!=='http://'+req.headers.host){res.writeHead(403).end();return}
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','SAMEORIGIN');
    if(url.pathname.startsWith('/api/')){
      const headers=new Headers();
      for(const [key,val] of Object.entries(req.headers))if(!key.startsWith('oai-authenticated-')&&val)headers.set(key,Array.isArray(val)?val.join(','):val);

      const ac=new AbortController();res.on('close',()=>ac.abort());
      let body;if(!['GET','HEAD'].includes(req.method)){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>4*1024*1024+8192){res.writeHead(413).end();return}chunks.push(chunk)}body=Buffer.concat(chunks)}
      const request=new Request(url,{method:req.method,headers,body,signal:ac.signal});
      const result=await handleApi(request,env,context);
      const headersOut=Object.fromEntries(result.headers);const cookies=result.headers.getSetCookie();if(cookies.length)headersOut['set-cookie']=cookies;res.writeHead(result.status,headersOut);res.flushHeaders();
      if(!result.body){res.end();return}
      const output=Readable.fromWeb(result.body);res.on('close',()=>output.destroy());output.on('error',()=>res.destroy());output.pipe(res);return;
    }
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return}
    const pathname=decodeURIComponent(url.pathname);
    if(!/^\/[a-zA-Z0-9_.\/-]*$/.test(pathname)||pathname.split('/').some(p=>p.startsWith('.'))){res.writeHead(404).end();return}
    const location=path.join(project,'public',pathname==='/'?'index.html':pathname);
    try{if(!(await stat(location)).isFile()){res.writeHead(404).end();return}const data=await readFile(location);res.writeHead(200,{'Content-Type':mime[path.extname(location)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(req.method==='HEAD'?null:data)}catch{res.writeHead(404).end()}
  }catch(err){console.error('Local request failed:',err.name);if(!res.headersSent)res.writeHead(500);res.end()}
});
let running=false;
const run=async()=>{if(running)return;running=true;try{await scheduledCare(env)}catch(err){console.error('Scheduled update failed:',err.name)}finally{running=false}};
const interval=setInterval(run,30000);interval.unref();
server.listen(port,'127.0.0.1',()=>console.log('Kinwell is ready at http://127.0.0.1:'+port));
process.on('SIGINT',()=>{clearInterval(interval);server.close(()=>process.exit(0))});