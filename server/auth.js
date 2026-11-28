import {SignJWT,jwtVerify} from '../vendor/kinwell-jose.mjs';

const issuer='kinwell',audience='kinwell-api',lifetime=900;
const encoder=new TextEncoder();
export const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))),x=>x.toString(16).padStart(2,'0')).join('');
const cookie=(r,name)=>(r.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1);
export function setCookie(req,name,value,seconds){return name+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+seconds+(new URL(req.url).protocol==='https:'?'; Secure':'')}
const json=(v,status=200,headers={})=>Response.json(v,{status,headers:{'Cache-Control':'private, no-store',...headers}});
async function signingKey(env){
  let row=await env.DB.prepare('SELECT secret FROM kw_signing WHERE id=1').first();
  if(!row){const bytes=crypto.getRandomValues(new Uint8Array(32));await env.DB.prepare('INSERT OR IGNORE INTO kw_signing(id,secret) VALUES (1,?)').bind(Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')).run();row=await env.DB.prepare('SELECT secret FROM kw_signing WHERE id=1').first()}
  return Uint8Array.from(row.secret.match(/../g),s=>parseInt(s,16));
}
async function source(req,env){
  const device=cookie(req,'kw_patient');
  if(device){
    if(!/^[a-f0-9]{64}$/.test(device))return null;
    const sid=await hash(device);
    const row=await env.DB.prepare('SELECT household_id,patient_id,expires_at FROM kw_devices WHERE hash=? AND expires_at>?').bind(sid,Date.now()).first();
    if(!row||(!row.patient_id&&!env.LOCAL_KINWELL))return null;
    return {sid,role:row.patient_id?'patient':'caregiver',householdId:row.household_id,patientId:row.patient_id||null,memberId:row.patient_id||null,displayName:row.patient_id?'Patient':'Caregiver',expires:Math.floor(row.expires_at/1000)};
  }
  const user=req.headers.get('oai-authenticated-user-id');
  if(env.LOCAL_KINWELL||!user)return null;
  const digest=await hash(user);
  return {sid:'sso-'+digest,role:'caregiver',householdId:'family-'+digest.slice(0,32),displayName:req.headers.get('oai-authenticated-user-full-name')||'Caregiver'};
}
export async function session(req,env){
  const auth=await source(req,env);
  if(!auth)return json({error:'Sign in to open your care workspace.',local:!!env.LOCAL_KINWELL},401);
  const exp=Math.min(Math.floor(Date.now()/1000)+lifetime,auth.expires||Infinity);
  const jwt=await new SignJWT({role:auth.role}).setProtectedHeader({alg:'HS256',typ:'JWT'}).setIssuer(issuer).setAudience(audience).setSubject(auth.sid).setIssuedAt().setExpirationTime(exp).sign(await signingKey(env));
  return json({role:auth.role,patientId:auth.patientId||null,displayName:auth.displayName,local:!!env.LOCAL_KINWELL},200,{'Set-Cookie':setCookie(req,'kw_access',jwt,lifetime)});
}
export async function authorize(req,env){
  const jwt=cookie(req,'kw_access');if(!jwt||jwt.length>2048)return null;
  const key=await signingKey(env);let claims;
  try{claims=(await jwtVerify(jwt,key,{issuer,audience,typ:'JWT',algorithms:['HS256'],requiredClaims:['sub','iat','exp','role'],maxTokenAge:'15m'})).payload}catch{return null}
  const auth=await source(req,env);return auth&&auth.sid===claims.sub&&auth.role===claims.role?auth:null;
}
export async function localLogin(req,env){
  if(!env.LOCAL_KINWELL)return json({error:'Use hosted sign-in.'},403);
  const {password}=await req.json();if(typeof password!=='string'||password.length>1024||!env.KINWELL_LOGIN_SECRET)return json({error:'Invalid access key.'},401);
  const expected=await hash(env.KINWELL_LOGIN_SECRET),actual=await hash(password);let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^actual.charCodeAt(i);
  if(diff)return json({error:'Invalid access key.'},401);
  const secret=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
  await env.DB.prepare('INSERT INTO kw_devices(hash,household_id,patient_id,expires_at) VALUES (?,?,?,?)').bind(await hash(secret),'family-'+(await hash('loopback-caregiver')).slice(0,32),'',Date.now()+8*3600000).run();
  return json({ok:true},200,{'Set-Cookie':setCookie(req,'kw_patient',secret,28800)});
}
export async function logout(req,env){
  const grant=cookie(req,'kw_patient');if(grant)await env.DB.prepare('DELETE FROM kw_devices WHERE hash=?').bind(await hash(grant)).run();
  const res=json({ok:true});for(const name of ['kw_patient','kw_access'])res.headers.append('Set-Cookie',setCookie(req,name,'',0));return res;
}