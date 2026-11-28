import {handleCore,tick,listPendingDeliveries,recordDelivery,patientExists} from './engine.js';
import {pushApi,dispatchPush} from './push.js';
import {handleHelpers,sendCaregiverNotification} from './helpers.js';

const json=(value,status=200,extra={})=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store',...extra}});
const token=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
function cookie(request){return (request.headers.get('cookie')||'').match(/(?:^|;\s*)kw_patient=([0-9a-f]{64})(?:;|$)/)?.[1];}
async function identity(request,env){
  const device=cookie(request);
  if(device){
    const session=await env.DB.prepare('SELECT household_id, patient_id FROM kw_devices WHERE hash=? AND expires_at>?').bind(await digest(device),Date.now()).first();
    if(session)return {role:'patient',householdId:session.household_id,patientId:session.patient_id,memberId:session.patient_id,displayName:'Patient'};
  }
  const userId=request.headers.get('oai-authenticated-user-id');
  if(!userId)return null;
  let displayName=request.headers.get('oai-authenticated-user-full-name')||'Caregiver';
  if(request.headers.get('oai-authenticated-user-full-name-encoding')==='percent-encoded-utf-8'){try{displayName=decodeURIComponent(displayName)}catch{}}
  return {role:'caregiver',householdId:'family-'+(await digest(userId)).slice(0,32),displayName};
}
async function pair(request,env){
  const body=await request.json();
  if(!/^[a-f0-9]{64}$/.test(body.token||''))return json({error:'This pairing link is invalid.'},400);
  const pass=await digest(body.token), now=Date.now(), sessionToken=token(),sessionHash=await digest(sessionToken);
  const results=await env.DB.batch([
    env.DB.prepare('INSERT INTO kw_devices(hash,household_id,patient_id,expires_at) SELECT ?,household_id,patient_id,? FROM kw_invitations WHERE hash=? AND expires_at>?').bind(sessionHash,now+30*86400000,pass,now),
    env.DB.prepare('DELETE FROM kw_invitations WHERE hash=?').bind(pass)
  ]);
  if(!results[0].meta.changes)return json({error:'This link has expired or was already used. Ask your caregiver for a new link.'},410);
  return json({ok:true},200,{'Set-Cookie':'kw_patient='+sessionToken+'; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict'+(new URL(request.url).protocol==='https:'?'; Secure':'')});
}
async function api(request,env,ctx){
  const url=new URL(request.url), path=url.pathname;
  if(!['GET','HEAD','POST'].includes(request.method))return json({error:'Method unavailable'},405);
  if(request.method==='POST'){
    if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.has('origin')&&request.headers.get('origin')!==url.origin))return json({error:'Cross-site request rejected.'},403);
    if(!['/api/scan','/api/photo'].includes(path)&&!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return json({error:'JSON body required.'},415);
  }
  if(path==='/api/pair'&&request.method==='POST')return pair(request,env);
  const auth=await identity(request,env);
  if(!auth)return json({error:'Sign in to open your care workspace.'},401);
  if(path.startsWith('/api/push/'))return pushApi(request,env,auth);
  if(path==='/api/session')return json({role:auth.role,patientId:auth.patientId||null,displayName:auth.displayName,local:!!env.LOCAL_KINWELL});
  if(path==='/api/invite'&&request.method==='POST'){
    if(auth.role!=='caregiver')return json({error:'Caregiver access required.'},403);
    const {patientId}=await request.json();
    if(typeof patientId!=='string'||!await patientExists(env,auth.householdId,patientId))return json({error:'Select a patient in your care circle.'},404);
    const code=token(),expiresAt=Date.now()+15*60000;
    await env.DB.prepare('INSERT INTO kw_invitations(hash,household_id,patient_id,expires_at) VALUES (?,?,?,?)').bind(await digest(code),auth.householdId,patientId,expiresAt).run();
    return json({url:url.origin+'/#pair='+code,expiresAt:new Date(expiresAt).toISOString()});
  }
  if(['/api/scan','/api/labels','/api/photo'].includes(path)||path.startsWith('/api/photo/'))return handleHelpers(request,env,ctx,auth);
  if(['/api/state','/api/events','/api/action'].includes(path))return handleCore(request,env,ctx,auth);
  return json({error:'Unknown endpoint.'},404);
}
export async function handleApi(request,env,ctx){
  try{return await api(request,env,ctx)}catch(error){
    if(error instanceof SyntaxError)return json({error:'The request could not be read.'},400);
    console.error('Kinwell API failed',new URL(request.url).pathname,error?.name);
    return json({error:'Your care workspace could not complete this request. Please try again.'},500);
  }
}
export async function scheduledCare(env){
  await tick(env);
  const scopes=new Map(), now=Date.now();
  await dispatchPush(env,async device=>{
    const scope=device.household_id+'|'+device.patient_id;
    if(scopes.has(scope))return scopes.get(scope);
    const response=await handleCore(new Request('https://kinwell.internal/api/state'),env,{waitUntil(){}},{householdId:device.household_id,patientId:device.patient_id,role:'patient'});
    if(!response.ok)return [];
    const state=await response.json();
    const reminders=[];
    for(const d of state.doses){
      const m=state.medications.find(m=>m.id===d.medicationId),p=state.patients.find(p=>p.id===d.patientId);
      const due=Date.parse(d.snoozeUntil||d.scheduledAt),elapsed=now-due;
      if(m?.isDemo||p?.isDemo||d.isDemo||d.patientId!==device.patient_id||elapsed<0||due<device.created_at||!['due','upcoming','snoozed'].includes(d.status))continue;
      const grace=Math.max(1,Number(m?.graceMinutes||30))*60000;
      if(elapsed<grace)reminders.push({id:d.id+'|'+due+'|'+(elapsed>=grace/2?'followup':'gentle')});
    }
    scopes.set(scope,reminders);return reminders;
  });
  if(!env.TWILIO_ACCOUNT_SID || (!env.TWILIO_AUTH_TOKEN&&!env.TWILIO_API_SECRET))return;
  const pending=await listPendingDeliveries(env,12);
  for(const item of pending){
    const delivery=await sendCaregiverNotification(env,{channel:item.channel,to:item.to});
    await recordDelivery(env,item.id,item.token,{sent:delivery.status==='accepted',error:delivery.status==='accepted'?null:delivery.status});
  }
}