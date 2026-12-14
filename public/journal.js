const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function compose(app){
  const dialog=document.createElement('dialog');dialog.className='kw-dialog';
  const patient=app.session.role==='patient';
  dialog.innerHTML='<h2>Write a care note</h2><form>'+(!patient?'<label>Care circle member<select required name="patient">'+app.state.patients.map(p=>'<option value="'+escape(p.id)+'">'+escape(p.name)+'</option>').join('')+'</select></label>':'')+'<label>Topic<select name="category"><option>Check-in</option><option>Refill</option><option>Appointment</option></select></label><label>Note<textarea name="note" rows="4" maxlength="600" required placeholder="What does the other person need to know?"></textarea></label><output aria-live="polite"></output><div class="kw-actions"><button type="button">Cancel</button><button class="primary">Share note</button></div></form>';
  document.body.append(dialog);dialog.showModal();const id=crypto.randomUUID(),form=dialog.querySelector('form');
  dialog.onclose=()=>{dialog.remove();app.render()};form.querySelector('[type=button]').onclick=()=>dialog.close();
  form.onsubmit=async ev=>{ev.preventDefault();ev.submitter.disabled=true;try{await app.action({type:'addNote',requestId:id,body:form.note.value,category:form.category.value,patientId:patient?app.session.patientId:form.patient.value});dialog.close();app.toast('Note shared.')}catch(e){form.querySelector('output').textContent=e.message;ev.submitter.disabled=false}};
}
export function renderJournal(mount,app,compact=false){
  const rows=app.state.journal||[],patient=app.session.role==='patient',pending=rows.filter(n=>n.role!==app.session.role&&!n.ack).length;
  const stamp=v=>new Intl.DateTimeFormat('en',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:app.state.household.timeZone}).format(new Date(v));
  const cards=rows.map(n=>'<article class="journal-entry"><header><span class="journal-topic">'+escape(n.category)+'</span><small>'+escape(stamp(n.createdAt))+'</small></header><p>'+escape(n.body)+'</p><footer><span>'+escape(n.author)+' · '+(patient?n.role:escape(app.state.patients.find(p=>p.id===n.patientId)?.name))+'</span>'+(n.ack?'<small>Seen by '+escape(n.ack.name)+'</small>':n.role===app.session.role?'<small>Awaiting acknowledgment</small>':'<button data-ack="'+escape(n.id)+'">Acknowledge</button>')+'</footer></article>').join('');
  const body='<div class="journal-intro"><div><h2>Care journal</h2><p>'+ (pending?pending+' awaiting your acknowledgment':'Notes shared between a patient and caregiver')+'</p></div><button class="primary" data-write>Write a note</button></div>'+(cards||'<div class="journal-empty">No notes yet. Share an appointment update, refill reminder, or check-in here.</div>');
  mount.innerHTML=compact?'<details class="journal-box"><summary>Care journal'+(pending?' ('+pending+' new)':'')+'</summary>'+body+'</details>':'<section class="journal-box">'+body+'</section>';
  mount.querySelector('[data-write]').onclick=()=>compose(app);
  mount.querySelectorAll('[data-ack]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await app.action({type:'ackNote',noteId:b.dataset.ack});app.toast('Acknowledged.')}catch(e){app.toast(e.message);b.disabled=false}});
}