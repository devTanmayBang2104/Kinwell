import {loadVendor} from './vendor-loader.js';
const val=x=>String(x??'');
export async function downloadReport(app,{patientId,month}={}){
  const state=app.state;
  const selected=month||app.dateKey(new Date()).slice(0,7);
  if(!/^\d{4}-\d{2}$/.test(selected))throw Error('Select a report month.');
  const patients=state.patients.filter(p=>!patientId||p.id===patientId);
  if(!patients.length)throw Error('Select a patient for this report.');
  await loadVendor('/vendor/jspdf.umd.min.js');
  const pdf=new window.jspdf.jsPDF({unit:'mm',format:'a4',compress:true});
  const fmt=new Intl.DateTimeFormat('en',{timeZone:state.household.timeZone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  const monthName=new Intl.DateTimeFormat('en',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(selected+'-15T12:00:00Z'));
  const hasMonth=d=>app.dateKey(d).startsWith(selected);
  pdf.setProperties({title:'Kinwell monthly care report - '+monthName,subject:'Recorded adherence and health readings',creator:'Kinwell'});
  let y=20;
  function header(){
    pdf.setFillColor(23,71,54);pdf.rect(0,0,210,28,'F');
    pdf.setTextColor(255);pdf.setFont('helvetica','bold');pdf.setFontSize(20);pdf.text('Kinwell',16,17);pdf.setFontSize(10);pdf.text('Monthly care report',194,16,{align:'right'});y=40;
  }
  function fit(h){if(y+h>274){pdf.addPage();header()}}
  function line(text,size=10,bold=false){
    pdf.setFont('helvetica',bold?'bold':'normal');pdf.setFontSize(size);const rows=pdf.splitTextToSize(val(text),177);for(const row of rows){fit(size*.42+2);pdf.setTextColor(32,54,44);pdf.setFont('helvetica',bold?'bold':'normal');pdf.setFontSize(size);pdf.text(row,16,y);y+=size*.42+2;}
  }
  function section(text){fit(18);y+=4;pdf.setDrawColor(205,220,209);pdf.line(16,y,194,y);y+=7;line(text,13,true);}
  header();line(monthName,19,true);line('Household time zone: '+state.household.timeZone);
  for(const [index,p] of patients.entries()){
    if(index){pdf.addPage();header()}
    section(p.name+(p.isDemo?' (sample profile)':''));
    const doses=state.doses.filter(d=>d.patientId===p.id&&hasMonth(d.scheduledAt));
    const completed=doses.filter(d=>['taken','missed','skipped'].includes(d.status));
    const taken=completed.filter(d=>d.status==='taken').length,missed=completed.filter(d=>d.status==='missed').length;
    line('Recorded adherence: '+(completed.length?Math.round(taken/completed.length*100)+'%':'No completed check-ins'));
    line(taken+' taken  |  '+missed+' missed  |  '+(completed.length-taken-missed)+' skipped  |  '+(doses.length-completed.length)+' pending');
    section('Medication summary');
    const meds=state.medications.filter(m=>m.patientId===p.id);
    for(const med of meds){
      const rows=completed.filter(d=>d.medicationId===med.id);
      line([med.name,med.strength].filter(Boolean).join('  '),10,true);
      line((med.dose?med.dose+'  |  ':'')+rows.filter(d=>d.status==='taken').length+' of '+rows.length+' completed check-ins marked taken.');
    }
    if(!meds.length)line('No medications recorded.');
    section('Vitals and symptom log');
    const vitals=state.vitals.filter(v=>v.patientId===p.id&&hasMonth(v.recordedAt)).sort((a,b)=>a.recordedAt.localeCompare(b.recordedAt));
    if(!vitals.length)line('No readings recorded for this month.');
    for(const v of vitals)line(fmt.format(new Date(v.recordedAt))+'   '+[v.type,v.value,v.unit,v.symptom].filter(Boolean).join('  '));
    const notes=doses.filter(d=>d.reason);
    if(notes.length){section('Check-in notes');for(const d of notes){line(fmt.format(new Date(d.scheduledAt))+'   '+(meds.find(m=>m.id===d.medicationId)?.name||'Dose')+' ('+d.status+') - '+d.reason)}}
  }
  const pages=pdf.getNumberOfPages();
  for(let i=1;i<=pages;i++){pdf.setPage(i);pdf.setFontSize(8);pdf.setTextColor(78,99,86);pdf.text('Kinwell  |  Patient and caregiver entries  |  '+monthName,16,286);pdf.text(i+' / '+pages,194,286,{align:'right'})}
  pdf.save('Kinwell-care-report-'+selected+'.pdf');
}