import {patientExists} from './engine.js';
const enc=new TextEncoder();
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const approvedEndpoint=value=>{try{
  const u=new URL(value);
  const hosts=['fcm.googleapis.com','updates.push.services.mozilla.com','push.services.mozilla.com','web.push.apple.com','notify.windows.com','push.apple.com'];
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.href.length<2400&&hosts.some(h=>u.hostname===h||u.hostname.endsWith('.'+h))&&u.pathname.length>1;
}catch{return false}};
async function key(env){
  let row=await env.DB.prepare("SELECT * FROM kw_push_keys WHERE id=1").first();
  if(row)return row;
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const pub=b64(await crypto.subtle.exportKey('raw',pair.publicKey));
  const jwk=JSON.stringify(await crypto.subtle.exportKey('jwk',pair.privateKey));
  await env.DB.prepare('INSERT OR IGNORE INTO kw_push_keys(id,pub,jwk) VALUES (1,?,?)').bind(pub,jwk).run();
  return env.DB.prepare("SELECT * FROM kw_push_keys WHERE id=1").first();
}
export async function pushApi(request,env,auth){
  const u=new URL(request.url);
  if(request.method==='GET'&&u.pathname==='/api/push/key')return json({publicKey:(await key(env)).pub});
  if(request.method!=='POST'||u.pathname!=='/api/push/subscribe')return json({error:'Unknown push request.'},404);
  const {endpoint,patientId}=await request.json();
  if(typeof patientId!=='string'||(auth.role==='patient'&&auth.patientId!==patientId)||!await patientExists(env,auth.householdId,patientId))return json({error:'Choose your patient profile.'},403);
  if(!approvedEndpoint(endpoint))return json({error:'The browser supplied an unsupported notification endpoint.'},422);
  const subject=env.VAPID_SUBJECT||(u.protocol==='https:'?u.origin:undefined);
  await env.DB.prepare('INSERT INTO kw_push_devices(endpoint,household_id,patient_id,subject,created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET household_id=excluded.household_id,patient_id=excluded.patient_id,subject=excluded.subject,created_at=excluded.created_at').bind(endpoint,auth.householdId,patientId,subject||'',Date.now()).run();
  return json({ok:true});
}
async function send(env,endpoint,subject){
  const config=await key(env),privateKey=await crypto.subtle.importKey('jwk',JSON.parse(config.jwk),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const claims={aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+21600};
  if(subject)claims.sub=subject;
  const unsigned=b64(enc.encode(JSON.stringify({alg:'ES256',typ:'JWT'})))+'.'+b64(enc.encode(JSON.stringify(claims)));
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,enc.encode(unsigned));
  return fetch(endpoint,{method:'POST',redirect:'error',headers:{TTL:'300',Urgency:'high',Authorization:'vapid t='+unsigned+'.'+b64(sig)+', k='+config.pub},signal:AbortSignal.timeout(8000)});
}
export async function dispatchPush(env,findReminders){
  const {results:devices}=await env.DB.prepare('SELECT * FROM kw_push_devices').all();
  if(!devices.length)return;
  for(const device of devices){
    const reminders=await findReminders(device);
    for(const reminder of reminders){
      const id=device.endpoint+'|'+reminder.id;
      const claim=await env.DB.prepare('INSERT OR IGNORE INTO kw_push_receipts(id,created_at) VALUES (?,?)').bind(id,Date.now()).run();
      if(!claim.meta.changes)continue;
      let res;
      try{res=await send(env,device.endpoint,device.subject)}catch{}
      if(res?.status===404||res?.status===410){await env.DB.prepare('DELETE FROM kw_push_devices WHERE endpoint=?').bind(device.endpoint).run();break}
      if(!res?.ok)await env.DB.prepare('DELETE FROM kw_push_receipts WHERE id=?').bind(id).run();
    }
  }
  await env.DB.prepare('DELETE FROM kw_push_receipts WHERE created_at<?').bind(Date.now()-5*86400000).run();
}