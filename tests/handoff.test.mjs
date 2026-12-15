import test from 'node:test';
import assert from 'node:assert/strict';
import {handoff} from '../public/handoff.js';

test('handoff respects member, time window, status, snooze and fractional stock', () => {
  const now = Date.UTC(2026,11,15,12);
  const at = h => new Date(now + h * 3600000).toISOString();
  const dose = (status,h,more={}) => ({patientId:'a',medicationId:'m',units:0.5,status,scheduledAt:at(h),...more});
  const state = {
    medications:[{id:'m',patientId:'a',stock:0.5}],
    doses:[dose('taken',-24),dose('skipped',-3),dose('missed',-25),dose('taken',-1,{patientId:'b'}),
      dose('upcoming',12),dose('upcoming',13),dose('snoozed',-1,{snoozeUntil:at(1)})],
    journal:[{patientId:'a',role:'patient',body:'Update'},{patientId:'b',role:'patient'},{patientId:'a',role:'patient',ack:{}},{patientId:'a',role:'caregiver'}]
  };
  const brief = handoff(state,'a',now);
  assert.equal(brief.taken,1);
  assert.deepEqual(brief.followup.map(d=>d.status),['skipped']);
  assert.deepEqual(brief.next.map(d=>d.status),['snoozed','upcoming']);
  assert.equal(brief.gaps[0].required,1);
  assert.equal(brief.notes.length,1);
  assert.equal(handoff(state,'',now).taken,2);
  assert.equal(handoff(state,'b',now).gaps.length,0);
});
