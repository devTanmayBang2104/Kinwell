import {icon,mark} from './icons.js';
import {renderView,openMedication,openDose} from './views.js';
import {drawOverview,drawTimeline} from './overview.js';
const root=document.querySelector('#kinwell');
export const escapeHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const e=escapeHtml;
const nav=[
  ['Workspace',[['overview','grid','Overview'],['timeline','calendar','Dose timeline'],['medications','pill','Medications'],['patients','users','Care circle']]],
  ['Care tools',[['vitals','activity','Vitals & symptoms'],['inventory','box','Pill inventory'],['insights','chart','Adherence insights'],['reports','file','Doctor reports']]],
];
const titles=Object.fromEntries(nav.flatMap(([,items])=>items.map(([id,,title])=>[id,title])));
Object.assign(titles,{alerts:'Care alerts',settings:'Settings',patient:'Patient view'});
const subtitles={overview:"Your family's medications and check-ins at a glance.",timeline:"Track each scheduled dose across your care circle."};
const session={role:'caregiver',displayName:'Caregiver'};
let page='overview',mobile=false,stream=null,live=false,requestId=0,refreshTimer,selectedDay=null,timelineFilter='all';
const app={state:null,session,patientId:null,icon,toast,navigate,action,dateKey,openMedication:()=>openMedication(app),openDose:d=>openDose(app,d),render:draw,
  get day(){return selectedDay||dateKey(new Date())},setDay(value){selectedDay=value;draw()},get doseFilter(){return timelineFilter},setDoseFilter(v){timelineFilter=v;draw()}};
const dateFormats=new Map(); const cachedDays=new Map();
function dateKey(v=new Date()){
  const zone=app.state?.household?.timeZone||'UTC',key=typeof v==='string'?zone+'|'+v:null;if(key&&cachedDays.has(key))return cachedDays.get(key);if(!dateFormats.has(zone))dateFormats.set(zone,new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}));const parts=dateFormats.get(zone).formatToParts(new Date(v));
  const fields=Object.fromEntries(parts.map(x=>[x.type,x.value]));const day=fields.year+'-'+fields.month+'-'+fields.day;if(key){if(cachedDays.size>12000)cachedDays.clear();cachedDays.set(key,day)}return day;
}
function toast(message){const host=document.getElementById('messages');host.textContent=message;host.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>host.classList.remove('show'),3600)}
async function api(path,options={}){
  const res=await fetch(path,{cache:'no-store',...options});let data;try{data=await res.json()}catch{throw Error('The server returned an unreadable response.')}
  if(!res.ok){const err=new Error(typeof data.error==='string'?data.error:data.message||'Please try again.');err.status=res.status;err.local=data.local;throw err}return data
}
async function refresh(redraw=true){
  const n=++requestId,state=await api('/api/state');if(n!==requestId)return;
  app.state=state;
  if(session.role==='patient')app.patientId=session.patientId;
  if(redraw&&!document.querySelector('dialog[open]')&&!document.activeElement?.closest('form')&&!document.activeElement?.matches('input,select,textarea'))draw();
}
async function action(payload){
  const result=await api('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  await refresh(false);if(!document.querySelector('dialog[open]'))draw();return result;
}
function navigate(id){if(!Object.hasOwn(titles,id))id='overview';if(session.role==='patient')id='patient';mobile=false;
  if(page==='patient'&&id!=='patient'&&session.role!=='patient')app.patientId=null;
  page=id;history.replaceState(null,'','#'+id);draw();window.scrollTo({top:0,behavior:'instant'});}
function avatar(name){return e((name||'Caregiver').trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase())}
function countAlerts(){return app.state.alerts.filter(a=>!a.read).length}
function syncBadge(){return '<span class="sync '+(live?'online':'')+'"><i></i>'+(live?'Live sync':'Connecting')+'</span>'}
function draw(){
  if(!app.state)return;
  const senior=page==='patient',roleRestricted=session.role==='patient',state=app.state,alerts=countAlerts();
  const current=Object.hasOwn(titles,page)?titles[page]:'Overview';
  const groups=nav.map(([group,items])=>(group==='Care tools'?'<details class="navgroup" '+(items.some(([id])=>id===page)?'open':'')+'><summary class="navcaption">Care tools</summary>':'<div class="navgroup"><div class="navcaption">'+group+'</div>')+items.map(([id,ic,label])=>'<button data-nav="'+id+'" class="navitem '+(page===id?'selected':'')+'" '+(page===id?'aria-current="page"':'')+'>'+icon(ic,19)+'<span>'+label+'</span></button>').join('')+(group==='Care tools'?'</details>':'</div>')).join('');
  const date=new Intl.DateTimeFormat('en-US',{timeZone:state.household.timeZone,weekday:'short',month:'short',day:'numeric',year:'numeric'}).format(new Date());
  root.innerHTML='<div class="layout '+(senior?'senior-layout ':'')+(mobile?'mobile-open':'')+'">'+(senior?'':'<div class="scrim" data-dismiss-menu></div><aside class="rail"><div class="brand">'+mark+'<span>Kinwell</span></div><div class="workspace"><span class="workspace-symbol">'+icon('users',20)+'</span><div><strong>'+e(state.household.name||'Family workspace')+'</strong><small>'+(state.isDemo?'Sample workspace':'Family workspace')+'</small></div></div><nav aria-label="Main navigation">'+groups+'</nav><div class="railfoot"><button data-nav="settings" class="navitem '+(page==='settings'?'selected':'')+'">'+icon('settings',19)+'Settings</button><div class="profile"><span class="profile-ava">'+avatar(session.displayName)+'</span><div><strong>'+e(session.displayName)+'</strong><small>Caregiver</small></div></div></div></aside>')+
  '<div class="workspace-main"><header class="topbar">'+(senior?'<div class="brand small">'+mark+'<span>Kinwell</span></div>':'<button aria-label="Open navigation" class="mobile-menu icon-button" data-menu>'+icon('menu')+'</button><div class="breadcrumbs">'+icon('panel',17)+'<span>Workspace</span><span class="slash">/</span><strong>'+e(current)+'</strong></div>')+
  '<div class="top-actions">'+(roleRestricted?'':'<div class="mode-switch" aria-label="Interface mode"><button class="'+(!senior?'active':'')+'" data-nav="overview">'+icon('layers',15)+'Caregiver</button><button class="'+(senior?'active':'')+'" data-nav="patient">'+icon('user',15)+'Patient</button></div>')+(senior?'':'<span class="top-divider"></span><button class="icon-button bell-button" data-nav="alerts" aria-label="Care alerts, '+alerts+' unread">'+icon('bell',19)+(alerts?'<i></i>':'')+'</button>')+'</div></header>'+
  '<main id="page-content" class="'+(senior?'senior-content':'content')+'">'+(page==='overview'||page==='timeline'?'<div class="page-heading"><div><div class="dateline">'+icon('calendar',14)+e(date)+'</div><h1>'+ (page==='overview'?'Care overview':'Dose timeline')+'</h1><p>'+subtitles[page]+'</p></div><button class="primary" data-add>'+icon('plus',17)+'Add medication</button></div>':'')+'<div id="surface"></div></main></div></div>';
  const mount=document.getElementById('surface');
  if(page==='overview')drawOverview(mount,app,syncBadge);
  else if(page==='timeline')drawTimeline(mount,app,true);
  else if(page==='settings')settings(mount);
  else renderView(page,mount,app);
  document.title=current+' · Kinwell';
  root.querySelectorAll('[data-nav]').forEach(b=>b.onclick=()=>navigate(b.dataset.nav));
  const exitButton=document.createElement('button');exitButton.className='text-action';exitButton.textContent='Sign out';root.querySelector('.top-actions').append(exitButton);exitButton.onclick=async()=>{await api('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});location.assign(!session.local&&!roleRestricted?'/signout-with-chatgpt':'/')};
  root.querySelector('[data-add]')?.addEventListener('click',()=>openMedication(app));
  root.querySelector('[data-menu]')?.addEventListener('click',()=>{mobile=true;root.querySelector('.layout').classList.add('mobile-open')});
  root.querySelector('[data-dismiss-menu]')?.addEventListener('click',()=>{mobile=false;root.querySelector('.layout').classList.remove('mobile-open')});
}
function settings(mount){
  const s=app.state.settings||app.state.household.settings||app.state.household;
  mount.innerHTML='<div class="page-heading"><div><h1>Care settings</h1><p>Manage time zones and critical-dose notifications.</p></div></div><form class="settings-form panel" id="preferences"><h2>Reminder preferences</h2><label>Household time zone<input name="timeZone" aria-describedby="tz-help" required value="'+e(app.state.household.timeZone)+'"><small id="tz-help">Use a time zone such as Asia/Kolkata or America/New_York.</small></label><label>Caregiver phone number<input name="contact" value="'+e(s.contact||'')+'" type="tel" placeholder="+1 202 555 0123"></label><label>Caregiver channel<select name="channel"><option value="sms">Text message</option><option value="whatsapp">WhatsApp</option><option value="voice">Phone call</option></select></label><label class="checkrow"><input type="checkbox" name="notifications" '+(s.notifications?'checked':'')+'> Send missed critical-dose alerts to this number</label><small>External alerts require a connected messaging provider. Sample records stay in this workspace.</small><button class="primary" type="submit">Save preferences</button><output aria-live="polite"></output></form>';
  const form=mount.querySelector('form');form.elements.channel.value=s.channel||'sms';form.onsubmit=async ev=>{ev.preventDefault();const b=form.querySelector('button');b.disabled=true;try{await action({type:'saveSettings',settings:{timeZone:form.timeZone.value.trim(),channel:form.channel.value,contact:form.contact.value.replace(/[\s()-]/g,''),notifications:form.notifications.checked}});toast('Reminder preferences saved.')}catch(err){form.querySelector('output').textContent=err.message}finally{b.disabled=false}};
}
function connect(){
  stream?.close();stream=new EventSource('/api/events');
  stream.onopen=()=>{live=true;document.querySelectorAll('.sync').forEach(el=>el.outerHTML=syncBadge());};
  stream.addEventListener('change',()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refresh().catch(()=>{}),120)});
  stream.onerror=()=>{live=false;document.querySelectorAll('.sync').forEach(el=>el.outerHTML=syncBadge())};
}
async function boot(){
  try{
    if(location.hash.startsWith('#pair=')){
      const token=location.hash.slice(6);history.replaceState(null,'','#patient');await api('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
    }
    Object.assign(session,await api('/api/session')); setInterval(()=>api('/api/session').catch(err=>{if(err.status===401)location.reload()}),600000);app.role=session.role;await refresh(false);
    page=session.role==='patient'?'patient':(Object.hasOwn(titles,location.hash.slice(1))?location.hash.slice(1):'overview');
    draw();connect();
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh().catch(()=>{})});
    setInterval(()=>{if(document.visibilityState==='visible')refresh().catch(()=>{})},60000);
    window.addEventListener('hashchange',()=>navigate(location.hash.slice(1)));
  }catch(err){
    if(err.status===401&&err.local){root.innerHTML='<main class="boot"><div class="brand">'+mark+'Kinwell</div><h1>Caregiver sign-in</h1><form class="settings-form panel"><label>Local access key<input type="password" autocomplete="current-password" required></label><small>Find your key in .kinwell/caregiver-access.key inside the project folder, or use the key set by your administrator.</small><button class="primary">Sign in</button><output aria-live="polite"></output></form></main>';const f=root.querySelector('form');f.onsubmit=async ev=>{ev.preventDefault();try{await api('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:f.querySelector('input').value})});location.reload()}catch(error){f.querySelector('output').textContent=error.message}};return}
    root.innerHTML='<main class="boot"><div class="brand">'+mark+'Kinwell</div><h1>'+ (err.status===401?'Open your care workspace':'Workspace unavailable')+'</h1><p>'+e(err.message)+'</p>'+(err.status===401?'<a class="primary" target="_top" href="/signin-with-chatgpt?return_to=%2F">Sign in with ChatGPT</a>':'<button class="primary" onclick="location.reload()">Try again</button>')+'</main>';
  }
}
boot();