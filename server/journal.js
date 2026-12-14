export function updateJournal(state,actor,action){
  const notes=state.journal??=[];
  if(action.type==='addNote'){
    const patientId=actor.role==='patient'?actor.patientId:action.patientId;
    if(!state.patients.some(p=>p.id===patientId))throw Error('Choose a member of your care circle.');
    const body=typeof action.body==='string'?action.body.trim():'';
    if(!body||body.length>600)throw Error('Write a note of 1 to 600 characters.');
    if(!['Check-in','Refill','Appointment'].includes(action.category))throw Error('Choose a note category.');
    if(!/^[a-f0-9-]{36}$/.test(action.requestId||''))throw Error('Invalid note request.');
    if(notes.some(n=>n.id===action.requestId&&n.authorId===actor.accountId))return;
    notes.unshift({id:action.requestId,patientId,body,category:action.category,author:actor.displayName,authorId:actor.accountId,role:actor.role,createdAt:new Date().toISOString()});
    return;
  }
  const note=notes.find(n=>n.id===action.noteId);
  if(!note||(actor.role==='patient'&&note.patientId!==actor.patientId)||actor.role===note.role)throw Error('Only the recipient can acknowledge this note.');
  if(!note.ack)note.ack={name:actor.displayName,at:new Date().toISOString()};
}