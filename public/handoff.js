const hour = 3_600_000;
const pending = new Set(['due', 'upcoming', 'snoozed']);

export function handoff(state, patientId, now = Date.now()) {
  const belongs = row => !patientId || row.patientId === patientId;
  const recent = [], next = [], required = new Map();
  for (const dose of state.doses.filter(belongs)) {
    const scheduled = Date.parse(dose.scheduledAt);
    const effective = Date.parse(dose.snoozeUntil || dose.scheduledAt);
    if (scheduled >= now - 24 * hour && scheduled <= now) recent.push(dose);
    if (pending.has(dose.status) && effective >= now && effective <= now + 12 * hour) {
      next.push({ ...dose, effective });
      required.set(dose.medicationId, (required.get(dose.medicationId) || 0) + Number(dose.units));
    }
  }
  const gaps = state.medications.filter(belongs).filter(m => required.get(m.id) > m.stock)
    .map(m => ({ ...m, required: required.get(m.id) }));
  const notes = (state.journal || []).filter(n => belongs(n) && !n.ack && n.role === 'patient');
  return {
    taken: recent.filter(d => d.status === 'taken').length,
    followup: recent.filter(d => ['due', 'missed', 'skipped'].includes(d.status))
      .sort((a,b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt)),
    next: next.sort((a,b) => a.effective - b.effective), gaps, notes
  };
}

function element(tag, value, className) {
  const el = document.createElement(tag);
  if (value != null) el.textContent = value;
  if (className) el.className = className;
  return el;
}

export function renderHandoff(mount, app) {
  const state = app.state;
  const patients = new Map(state.patients.map(p => [p.id, p.name]));
  const meds = new Map(state.medications.map(m => [m.id, m]));
  const selected = patients.has(app.handoffPatient) ? app.handoffPatient : '';
  const now = Date.now();
  const brief = handoff(state, selected, now);
  const fmt = new Intl.DateTimeFormat('en', {month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZone:state.household.timeZone});
  const page = element('section', null, 'handoff');
  const heading = element('header', null, 'page-heading');
  const intro = element('div');
  intro.append(element('h1','Shift handoff'), element('p',(patients.get(selected) || 'All family members') + ' · ' + fmt.format(now) + ' · ' + state.household.timeZone));
  const tools = element('div', null, 'kw-actions handoff-controls');
  const select = element('select');
  select.setAttribute('aria-label','Family member');
  select.add(new Option('All family members',''));
  for (const [id,name] of patients) select.add(new Option(name,id));
  select.value = selected;
  select.onchange = () => { app.handoffPatient = select.value; app.render(); };
  const print = element('button','Print brief','primary');
  print.onclick = () => window.print();
  tools.append(select, print);
  heading.append(intro, tools);
  page.append(heading);
  const grid = element('div', null, 'handoff-grid');
  function section(title, summary, rows, empty) {
    const card = element('section', null, 'panel handoff-card');
    card.append(element('h2', title), element('p', summary));
    if (rows.length) {
      const list = element('ul');
      for (const [name,detail] of rows) {
        const item = element('li');
        item.append(element('strong',name),element('span',detail));
        list.append(item);
      }
      card.append(list);
    } else card.append(element('div', empty, 'handoff-empty'));
    grid.append(card);
  }
  const describe = d => [meds.get(d.medicationId)?.name || 'Medication', patients.get(d.patientId)].filter(Boolean).join(' · ');
  section('Dose follow-up', brief.taken + ' marked taken among doses scheduled in the past 24 hours.',
    brief.followup.map(d => [describe(d), [fmt.format(Date.parse(d.scheduledAt)),d.status,d.reason].filter(Boolean).join(' · ')]), 'No due, skipped or missed doses in this window.');
  section('Next 12 hours','Pending doses in scheduled order. Snoozed doses use the reminder time.',
    brief.next.map(d => [describe(d), [fmt.format(d.effective),d.units+' unit(s)',d.status].join(' · ')]), 'No upcoming doses in this window.');
  section('Supply check','Recorded stock compared with the upcoming doses listed here.',
    brief.gaps.map(m => [m.name+' · '+patients.get(m.patientId), m.stock+' in stock · '+m.required+' needed']), brief.next.length ? 'Recorded stock covers the listed doses.' : 'No upcoming doses to check.');
  section('Patient notes','Patient updates awaiting caregiver acknowledgment in the care journal.',
    brief.notes.map(n => [patients.get(n.patientId)+' · '+n.category,n.body]), 'No patient notes awaiting acknowledgment.');
  page.append(grid);
  mount.replaceChildren(page);
}
