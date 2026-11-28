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
  const grant=cookie(req,'kw_login');
  if(!grant||!/^[a-f0-9]{64}$/.test(grant))return null;
  const sid=await hash(grant);
  const row=await env.DB.prepare('SELECT a.id,a.name,a.role,a.household_id,a.patient_id,l.expires_at FROM kw_logins l JOIN kw_accounts a ON a.id=l.account_id WHERE l.hash=? AND l.expires_at>?').bind(sid,Date.now()).first();
  if(!row)return null;
  return {sid,accountId:row.id,displayName:row.name,role:row.role,householdId:row.household_id,patientId:row.patient_id,memberId:row.patient_id,expires:Math.floor(row.expires_at/1000)};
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
const random=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
async function passwordHash(password,salt){
  const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:100000,hash:'SHA-256'},key,256);
  return Array.from(new Uint8Array(bits),b=>b.toString(16).padStart(2,'0')).join('');
}
async function bounded(env,bucket,max){
  const window=Math.floor(Date.now()/600000);
  const row=await env.DB.prepare('INSERT INTO kw_attempts(bucket,window,count) VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN window=excluded.window THEN count+1 ELSE 1 END,window=excluded.window RETURNING count').bind(await hash(bucket),window).first();
  return row.count<=max;
}
export async function accountLogin(req,env,register){
  const body=await req.json(),email=String(body.email||'').trim().toLowerCase(),password=body.password;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||typeof password!=='string'||password.length>256)return json({error:'Enter a valid email and password.'},400);
  const ip=req.headers.get('cf-connecting-ip')||'local';
  if(!await bounded(env,'ip:'+ip,100)||!await bounded(env,'account:'+email,20))return json({error:'Too many attempts. Try again in ten minutes.'},429);
  let account;
  if(register){
    const name=String(body.name||'').trim(),role=body.role;
    if(!name||name.length>80||!['caregiver','patient'].includes(role)||password.length<12)return json({error:'Enter your name, choose a role and use a password of at least 12 characters.'},400);
    const id=crypto.randomUUID(),salt=random(),digest=await passwordHash(password,salt);
    const result=await env.DB.prepare('INSERT OR IGNORE INTO kw_accounts(id,email,name,role,salt,password_hash,household_id) VALUES (?,?,?,?,?,?,?)').bind(id,email,name,role,salt,digest,role==='caregiver'?'family-'+id:null).run();
    if(!result.meta.changes)return json({error:'Unable to register this email. Try signing in.'},409);
    account={id};
  }else{
    account=await env.DB.prepare('SELECT id,salt,password_hash FROM kw_accounts WHERE email=?').bind(email).first();
    const digest=await passwordHash(password,account?.salt||'kinwell-missing-account'),expected=account?.password_hash||'0'.repeat(64);
    let mismatch=0;for(let i=0;i<64;i++)mismatch|=digest.charCodeAt(i)^expected.charCodeAt(i);
    if(!account||mismatch)return json({error:'Incorrect email or password.'},401);
  }
  const grant=random();await env.DB.prepare('INSERT INTO kw_logins(hash,account_id,expires_at) VALUES (?,?,?)').bind(await hash(grant),account.id,Date.now()+8*3600000).run();
  return json({ok:true},200,{'Set-Cookie':setCookie(req,'kw_login',grant,28800)});
}
export async function connectPatient(req,env,auth){
  if(auth.role!=='patient')return json({error:'Sign in with a patient account to accept this invitation.'},403);
  if(auth.patientId)return json({error:'This account is already connected to a patient profile.'},409);
  const {token}=await req.json();if(typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token))return json({error:'Invalid invitation link.'},400);
  const invite=await hash(token),now=Date.now();
  const [result]=await env.DB.batch([
    env.DB.prepare('UPDATE OR IGNORE kw_accounts SET (household_id,patient_id)=(SELECT household_id,patient_id FROM kw_invitations WHERE hash=?) WHERE id=? AND role=? AND patient_id IS NULL AND EXISTS(SELECT 1 FROM kw_invitations WHERE hash=? AND expires_at>?)').bind(invite,auth.accountId,'patient',invite,now),
    env.DB.prepare('DELETE FROM kw_invitations WHERE hash=? AND EXISTS(SELECT 1 FROM kw_accounts a WHERE a.id=? AND a.household_id=kw_invitations.household_id AND a.patient_id=kw_invitations.patient_id)').bind(invite,auth.accountId)
  ]);
  return result.meta.changes?json({ok:true}):json({error:'Invitation expired, already used, or profile already connected.'},409);
}
export async function logout(req,env){
  const grant=cookie(req,'kw_login');if(grant)await env.DB.prepare('DELETE FROM kw_logins WHERE hash=?').bind(await hash(grant)).run();
  const res=json({ok:true});for(const name of ['kw_login','kw_access','kw_patient'])res.headers.append('Set-Cookie',setCookie(req,name,'',0));return res;
}