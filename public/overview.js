import {icon} from './icons.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const dayOffset=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
const M=(state,id)=>state.medications.find(m=>m.id===id)||{};
const P=(state,id)=>state.patients.find(p=>p.id===id)||{};
const terminal=new Set(['taken','skipped','missed']);
const statuses={taken:'Taken',upcoming:'Upcoming',due:'Due now',missed:'Missed',skipped:'Skipped',snoozed:'Snoozed'};
function time(iso,zone){return new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit'}).format(new Date(iso))}
function initials(p){return esc(p.initials||String(p.name||'?').split(' ').map(w=>w[0]).slice(0,2).join(''))}
function percentage(ds){return ds.length?Math.round(ds.filter(x=>x.status==='taken').length/ds.length*100):null}
function personOption(p){return '<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>'}
function miniTrend(points){
  if(points.filter(x=>x!==null).length<2)return '';
  const values=points.filter(x=>x!==null),min=Math.min(...values)-4,max=Math.max(...values)+2;
  const seg=values.map((v,i)=>((i/(values.length-1))*66+2).toFixed(1)+','+(23-(v-min)/(max-min)*20).toFixed(1)).join(' ');
  return '<svg class="sparkline" viewBox="0 0 70 28" aria-hidden="true"><polyline points="'+seg+'" fill="none" stroke="#389679" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>'
}
function tile(id,ic,color,title,value,meta,graphic=''){return '<button class="metric panel" data-nav="'+id+'"><div class="metric-head"><span class="metric-ic '+color+'">'+icon(ic,18)+'</span><span>'+title+'</span></div><div class="metric-val"><strong>'+esc(value)+'</strong>'+graphic+'</div><span class="metric-meta">'+meta+'</span></button>'}
function lowEstimate(m,app){
  if(Number.isFinite(m.daysLeft))return m.daysLeft;
  const first=dayOffset(app.dateKey(new Date()),-7),today=app.dateKey(new Date());
  const course=app.state.doses.filter(d=>d.medicationId===m.id&&app.dateKey(d.scheduledAt)>=first&&app.dateKey(d.scheduledAt)<today);
  let units=course.reduce((s,d)=>s+Number(d.units||1),0)/7;
  if(!units){const r=m.rule||{};units=Number(m.units||1)*(r.type==='interval'?24/(r.intervalHours||24):r.type==='weekly'?(r.days||[]).length/7*Math.max(1,(r.times||[]).length):Math.max(1,(r.times||[]).length))}
  return units?Math.floor(m.stock/units):Infinity;
}
export function drawOverview(mount,app,syncBadge){
  const s=app.state,today=app.dateKey(new Date()), filter=id=>!app.patientId||id===app.patientId;
  const ds=s.doses.filter(d=>filter(d.patientId)),todays=ds.filter(d=>app.dateKey(d.scheduledAt)===today),done=todays.filter(d=>d.status==='taken').length;
  const past=ds.filter(d=>terminal.has(d.status)&&app.dateKey(d.scheduledAt)<=today&&app.dateKey(d.scheduledAt)>=dayOffset(today,-29));
  const pct=percentage(past),completion=todays.length?Math.round(done/todays.length*100):0;
  const left=todays.filter(d=>['due','upcoming','snoozed'].includes(d.status)).length;
  const alerts=s.alerts.filter(a=>!a.read&&filter(a.patientId));const meds=s.medications.filter(m=>filter(m.patientId)&&m.active!==false);
  const low=meds.filter(m=>lowEstimate(m,app)<=5);
  const week=Array.from({length:7},(_,i)=>percentage(past.filter(d=>app.dateKey(d.scheduledAt)===dayOffset(today,i-6))));
  const circles=s.patients.map((p,i)=>{
    const pd=todays.filter(d=>d.patientId===p.id),pct=percentage(pd)||0;
    return '<button class="person-row" data-person="'+esc(p.id)+'" aria-label="View doses for '+esc(p.name)+'"><span class="portrait tint-'+(i%4)+'">'+initials(p)+'</span><div class="person-meta"><strong>'+esc(p.name)+'</strong><small>'+esc(p.relation||'Family member')+' <span>·</span> '+s.medications.filter(m=>m.patientId===p.id&&m.active!==false).length+' medications</small></div>'+icon('right',16)+'</button>'
  }).join('');
  const attention=[...alerts].sort((a,b)=>(b.severity==='critical')-(a.severity==='critical')||new Date(b.createdAt)-new Date(a.createdAt)).slice(0,2);
  const next=todays.filter(d=>['due','upcoming','snoozed'].includes(d.status)).sort((a,b)=>Date.parse(a.snoozeUntil||a.scheduledAt)-Date.parse(b.snoozeUntil||b.scheduledAt))[0];
  const label=next?(next.status==='due'?'Due now':'Next scheduled dose'):'Daily check-in';
  const weekRate=percentage(past.filter(d=>app.dateKey(d.scheduledAt)>=dayOffset(today,-6)));
  const bars=week.map((v,i)=>{const day=dayOffset(today,i-6),name=new Intl.DateTimeFormat('en',{weekday:'short',timeZone:'UTC'}).format(new Date(day+'T12:00Z'));return '<span class="week-col" title="'+day+' · '+(v===null?'No completed doses':v+'% taken')+'"><span class="week-track"><i class="week-fill" style="height:'+(v||0)+'%"></i></span><small>'+name+'</small></span>'}).join('');
  mount.innerHTML='<div class="feature-grid"><section class="focus-card"><div class="focus-content"><div class="focus-label">'+icon('clock',16)+label+'</div><h2>'+esc(next?M(s,next.medicationId).name:done+' of '+todays.length+' taken')+'</h2><p>'+esc(next?[P(s,next.patientId).name,time(next.snoozeUntil||next.scheduledAt,s.household.timeZone)].join(' · '):'Today’s scheduled doses')+'</p><button class="focus-button" '+(next?'data-focus-dose':'data-nav="timeline"')+'>'+(next?'Review dose':'View timeline')+'</button></div><img class="focus-art" src="/pillbox.png" alt=""></section><button class="week-card" data-nav="insights" aria-label="Open weekly adherence insights"><span class="week-label">'+icon('activity',16)+'Weekly adherence</span><strong class="week-number">'+(weekRate===null?'—':weekRate+'%')+'</strong><span class="week-bars">'+bars+'</span></button></div>'+
  '<div class="summary-strip"><button data-nav="timeline">'+icon('circlecheck',16)+'<b>'+done+'/'+todays.length+'</b> doses taken</button><button data-nav="alerts">'+icon('bell',16)+'<b>'+alerts.length+'</b> unread alerts</button><button data-nav="inventory">'+icon('box',16)+'<b>'+low.length+'</b> low stock</button></div>'+
  '<div class="overview-grid"><div class="left-stack"><div id="overview-timeline"></div></div><aside class="side-stack"><section class="panel circle-card"><div class="section-title"><div class="title-icon mint">'+icon('users',18)+'</div><h2>Care circle</h2></div>'+circles+'<button class="text-action" data-nav="patients">Manage care circle '+icon('right',14)+'</button></section>'+
  '<section class="panel attention"><div class="section-title"><div class="title-icon peach">'+icon('bell',18)+'</div><h2>Needs attention</h2></div>'+(attention.length?attention.map(a=>'<button class="alert-row" data-nav="alerts"><i class="alert-dot '+(a.severity==='critical'?'urgent':'')+'"></i><span><strong>'+esc(a.title)+'</strong><small>'+esc(a.message)+'</small></span></button>').join(''):'<div class="quiet">'+icon('circlecheck',18)+'No unread alerts.</div>')+'<button class="text-action" data-nav="alerts">View alerts '+icon('right',14)+'</button></section></aside></div>';
  mount.querySelector('[data-focus-dose]')?.addEventListener('click',()=>app.openDose(next));
  const pending=(s.journal||[]).filter(note=>note.role==='patient'&&!note.ack).length;
  const journal=document.createElement('button');journal.dataset.nav='journal';
  journal.innerHTML=icon('file',16)+(pending?'<b>'+pending+'</b> unread care notes':'Care journal');
  mount.querySelector('.summary-strip').append(journal);
  drawTimeline(mount.querySelector('#overview-timeline'),app,false,syncBadge);
  mount.querySelectorAll('[data-person]').forEach(b=>b.onclick=()=>{app.patientId=b.dataset.person;app.navigate('timeline')});
}
function badge(status){return '<span class="status '+esc(status)+'"><i></i>'+esc(statuses[status]||status)+'</span>'}
const medColor=m=>({blue:'#abc9e7',white:'#e4e6e2',pink:'#e8b3bf',yellow:'#edd494',orange:'#ecb895',green:'#a8d6ba',purple:'#cbb7df',red:'#e0a8a1'})[String(m.color).toLowerCase()]||'#b4d9ce';
export function drawTimeline(mount,app,full=false,syncBadge=()=>''){
  const s=app.state,zone=s.household.timeZone,today=app.dateKey(new Date()),day=app.day;
  let doses=s.doses.filter(d=>app.dateKey(d.scheduledAt)===day&&(!app.patientId||d.patientId===app.patientId)&&(!full||app.doseFilter==='all'||d.status===app.doseFilter)).sort((a,b)=>Date.parse(a.scheduledAt)-Date.parse(b.scheduledAt));
  const rows=full?doses:doses.slice(0,6);
  const dayLabel=day===today?'Today':new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'));
  const htmlRows=rows.map(d=>{
    const m=M(s,d.medicationId),p=P(s,d.patientId),ix=Math.max(0,s.patients.findIndex(x=>x.id===p.id)),hint=[m.strength,m.meal&&m.meal!=='none'?m.meal:''].filter(Boolean).join(' · ');
    return '<button class="dose-row" data-dose="'+esc(d.id)+'" aria-label="'+esc([m.name,p.name,time(d.scheduledAt,zone),statuses[d.status]].join(', '))+'"><span class="dose-time"><i class="'+esc(d.status)+'"></i>'+esc(time(d.scheduledAt,zone))+'</span><span class="dose-med"><span class="pill-swatch" aria-hidden="true"><i style="--pill:'+medColor(m)+'"></i></span><span><strong>'+esc(m.name||'Medication')+'</strong><small>'+esc(hint||m.dose||'Scheduled dose')+'</small></span></span><span class="dose-person"><span class="mini-ava tint-'+ix%4+'">'+initials(p)+'</span><span>'+esc((p.name||'').split(' ')[0])+'</span></span>'+badge(d.status)+'</button>'
  }).join('');
  mount.innerHTML='<section class="panel timeline-card"><div class="timeline-top"><div class="section-title"><div class="title-icon mint">'+icon('calendar',18)+'</div><h2>'+(full?'Scheduled doses':'Dose timeline')+'</h2></div>'+syncBadge()+'</div><div class="timeline-tools"><div class="day-picker"><button data-shift="-1" aria-label="Previous day" '+(day<=dayOffset(today,-29)?'disabled':'')+'>'+icon('left',15)+'</button><span>'+esc(dayLabel)+'</span><button data-shift="1" aria-label="Next day" '+(day>=dayOffset(today,1)?'disabled':'')+'>'+icon('right',15)+'</button></div><div class="filter-row"><label class="compact-select">'+icon('users',14)+'<select id="member-filter" aria-label="Filter by person"><option value="">All members</option>'+s.patients.map(personOption).join('')+'</select>'+icon('chevron',12)+'</label>'+(full?'<label class="compact-select"><select id="status-filter" aria-label="Dose status"><option value="all">All statuses</option>'+Object.entries(statuses).map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select>'+icon('chevron',12)+'</label>':'')+'</div></div>'+
  '<div class="dose-table"><div class="dose-labels" aria-hidden="true"><span>Time</span><span>Medication</span><span>Member</span><span>Status</span></div>'+ (htmlRows||'<div class="empty-doses">'+icon('calendar',24)+'<p>No doses match this date and filter.</p></div>')+'</div>'+(!full?'<div class="timeline-foot"><span>'+doses.length+' scheduled '+(doses.length===1?'dose':'doses')+'</span><button class="text-action" data-nav="timeline">Full timeline '+icon('right',14)+'</button></div>':'')+'</section>';
  if(full){
    const start = day<dayOffset(today,-24)?dayOffset(today,-29):dayOffset(day,-5);
    const ribbon=document.createElement('div');ribbon.className='date-ribbon';ribbon.setAttribute('aria-label','Select timeline day');
    for(let i=0;i<7;i++){
      const key=dayOffset(start,i),d=new Date(key+'T12:00:00Z'),button=document.createElement('button');
      button.setAttribute('aria-pressed',String(day===key));button.setAttribute('aria-label',key);
      button.innerHTML='<small>'+new Intl.DateTimeFormat('en',{weekday:'short',timeZone:'UTC'}).format(d)+'</small><strong>'+d.getUTCDate()+'</strong>';
      button.disabled=key>dayOffset(today,1);button.onclick=()=>app.setDay(key);ribbon.append(button);
    }
    mount.querySelector('.dose-table').before(ribbon);
  }
  mount.querySelectorAll('[data-shift]').forEach(b=>b.onclick=()=>app.setDay(dayOffset(day,Number(b.dataset.shift))));
  const select=mount.querySelector('#member-filter');select.value=app.patientId||'';select.onchange=()=>{app.patientId=select.value||null;app.render()};
  const status=mount.querySelector('#status-filter');if(status){status.value=app.doseFilter;status.onchange=()=>app.setDoseFilter(status.value)}
  mount.querySelectorAll('[data-dose]').forEach(b=>b.onclick=()=>app.openDose(s.doses.find(d=>d.id===b.dataset.dose)));
}