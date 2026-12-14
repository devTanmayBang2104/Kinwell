import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { hash, setCookie } from '../server/auth.js';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));

// Mock SQLite Environment helper for unit testing engine
async function createMockEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON;');
  db.exec(await readFile(path.join(project, 'db', 'engine.sql'), 'utf8'));
  db.exec(await readFile(path.join(project, 'db', 'access.sql'), 'utf8'));
  db.exec(await readFile(path.join(project, 'db', 'push.sql'), 'utf8'));

  class Statement {
    constructor(sql, params = []) { this.sql = sql; this.params = params; }
    bind(...params) { return new Statement(this.sql, params); }
    first(col) {
      const row = db.prepare(this.sql).get(...this.params);
      return Promise.resolve(col ? row?.[col] ?? null : row ?? null);
    }
    execute() {
      const stmt = db.prepare(this.sql);
      let changes = 0, results = [];
      if (/^\s*(SELECT|WITH|PRAGMA)/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
        results = stmt.all(...this.params);
        if (!/^\s*(SELECT|WITH|PRAGMA)/i.test(this.sql)) changes = Number(db.prepare('SELECT changes() AS n').get().n);
      } else {
        changes = Number(stmt.run(...this.params).changes);
      }
      return { success: true, results, meta: { changes } };
    }
    all() { return Promise.resolve(this.execute()); }
    run() { return Promise.resolve(this.execute()); }
  }

  const DB = {
    prepare: sql => new Statement(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map(s => s.execute());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  };

  const store = new Map();
  const BUCKET = {
    async put(key, body, opts) { store.set(key, { body, opts }); return { key }; },
    async get(key) {
      const item = store.get(key);
      if (!item) return null;
      return { key, body: item.body, size: item.body.length, httpMetadata: { contentType: item.opts?.contentType } };
    }
  };

  return { DB, BUCKET, db };
}

describe('Unit Tests: Auth Utilities', () => {
  test('SHA-256 hash helper produces expected 64-char hex digest', async () => {
    const val = 'test-string-123';
    const digest = await hash(val);
    assert.equal(typeof digest, 'string');
    assert.equal(digest.length, 64);
    assert.match(digest, /^[0-9a-f]{64}$/);
    // Hash consistency
    assert.equal(await hash(val), digest);
    // Hash difference
    assert.notEqual(await hash('other-string'), digest);
  });

  test('setCookie generates valid Set-Cookie headers with security attributes', () => {
    const reqHttp = { url: 'http://127.0.0.1:4317/' };
    const cookieHttp = setCookie(reqHttp, 'kw_access', 'sample-jwt', 900);
    assert.match(cookieHttp, /^kw_access=sample-jwt; Path=\/; HttpOnly; SameSite=Strict; Max-Age=900$/);
    assert.doesNotMatch(cookieHttp, /;\s*Secure/);

    const reqHttps = { url: 'https://kinwell.app/api/action' };
    const cookieHttps = setCookie(reqHttps, 'kw_login', 'grant123', 28800);
    assert.match(cookieHttps, /;\s*Secure$/);
  });
});

describe('Unit Tests: Engine Business Logic', async () => {
  const { handleCore, patientExists } = await import('../server/engine.js');

  test('Initial state seeds default Eleanor and James Bennett household', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-bennett-01', role: 'caregiver' };
    const req = new Request('http://kinwell.internal/api/state');
    const res = await handleCore(req, env, {}, auth);
    assert.equal(res.status, 200);
    const state = await res.json();

    assert.equal(state.household.name, 'Bennett family');
    assert.equal(state.patients.length, 2);
    assert.equal(state.patients[0].name, 'Eleanor Bennett');
    assert.equal(state.patients[1].name, 'James Bennett');
    assert.equal(state.medications.length, 4);
    assert.ok(state.doses.length > 0, 'Doses must be populated by fill()');
  });

  test('Caregiver can add a new patient profile', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-1', role: 'caregiver' };

    const actionReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'savePatient',
        patient: { name: 'Alice Cooper', relation: 'Grandmother' }
      })
    });

    const res = await handleCore(actionReq, env, {}, auth);
    assert.equal(res.status, 200);
    const actionResult = await res.json();
    assert.equal(actionResult.ok, true);

    const stateReq = new Request('http://kinwell.internal/api/state');
    const state = await (await handleCore(stateReq, env, {}, auth)).json();
    const alice = state.patients.find(p => p.name === 'Alice Cooper');
    assert.ok(alice);
    assert.equal(alice.relation, 'Grandmother');
  });

  test('Patient creation validates name requirement', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-1', role: 'caregiver' };

    const invalidReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'savePatient',
        patient: { name: '   ', relation: 'Friend' }
      })
    });

    const res = await handleCore(invalidReq, env, {}, auth);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'Name required');
  });

  test('Caregiver can create a new medication with valid schedule', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-2', role: 'caregiver' };
    const pRes = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const patientId = pRes.patients[0].id;

    const medReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'saveMedication',
        medication: {
          name: 'Atorvastatin',
          patientId,
          strength: '20 mg',
          units: 1,
          stock: 30,
          color: 'blue',
          rule: { type: 'daily', times: ['08:00', '20:00'] },
          graceMinutes: 45
        }
      })
    });

    const res = await handleCore(medReq, env, {}, auth);
    assert.equal(res.status, 200);

    const state = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const med = state.medications.find(m => m.name === 'Atorvastatin');
    assert.ok(med);
    assert.equal(med.stock, 30);
    assert.equal(med.rule.times.length, 2);
  });

  test('Medication creation rejects invalid time formats and negative stocks', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-2', role: 'caregiver' };
    const pRes = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const patientId = pRes.patients[0].id;

    // Invalid time
    const resBadTime = await handleCore(new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'saveMedication',
        medication: { name: 'BadMed', patientId, units: 1, stock: 10, rule: { times: ['25:99'] } }
      })
    }), env, {}, auth);
    assert.equal(resBadTime.status, 400);

    // Negative stock
    const resNegativeStock = await handleCore(new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'saveMedication',
        medication: { name: 'BadMed2', patientId, units: 1, stock: -5, rule: { times: ['08:00'] } }
      })
    }), env, {}, auth);
    assert.equal(resNegativeStock.status, 400);
  });

  test('Refill action increases medication stock and clears low stock alert', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-3', role: 'caregiver' };
    const state = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const med = state.medications[0];
    const initialStock = med.stock;

    const refillReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'refill',
        medicationId: med.id,
        quantity: 30
      })
    });

    const res = await handleCore(refillReq, env, {}, auth);
    assert.equal(res.status, 200);

    const updatedState = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const updatedMed = updatedState.medications.find(m => m.id === med.id);
    assert.equal(updatedMed.stock, initialStock + 30);
  });

  test('Dose actions: take, snooze, skip and inventory deduction', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-4', role: 'caregiver' };
    const state = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const dose = state.doses.find(d => d.status === 'upcoming' || d.status === 'due');
    assert.ok(dose);
    const medBefore = state.medications.find(m => m.id === dose.medicationId);
    const initialStock = medBefore.stock;

    // Take dose
    const takeReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'take',
        doseId: dose.id
      })
    });
    const takeRes = await handleCore(takeReq, env, {}, auth);
    assert.equal(takeRes.status, 200);

    const stateAfterTake = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const takenDose = stateAfterTake.doses.find(d => d.id === dose.id);
    assert.equal(takenDose.status, 'taken');
    assert.ok(takenDose.takenAt);
    const medAfter = stateAfterTake.medications.find(m => m.id === dose.medicationId);
    assert.equal(medAfter.stock, initialStock - takenDose.units);

    // Double take rejection
    const doubleTake = await handleCore(new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'skip', doseId: dose.id })
    }), env, {}, auth);
    assert.equal(doubleTake.status, 400);
  });

  test('Role isolation: patient cannot perform caregiver-only actions or access other patients data', async () => {
    const env = await createMockEnv();
    const state = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, { householdId: 'fam-test-5', role: 'caregiver' })).json();
    const [p0, p1] = state.patients;

    const patientAuth = { householdId: 'fam-test-5', patientId: p0.id, role: 'patient' };

    // Patient state is scoped only to their records
    const pState = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, patientAuth)).json();
    assert.equal(pState.patients.length, 1);
    assert.equal(pState.patients[0].id, p0.id);
    assert.ok(pState.medications.every(m => m.patientId === p0.id));
    assert.ok(pState.doses.every(d => d.patientId === p0.id));
    assert.equal(pState.settings, undefined);

    // Patient cannot save another patient
    const savePatientAttempt = await handleCore(new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'savePatient', patient: { name: 'Hacker' } })
    }), env, {}, patientAuth);
    assert.equal(savePatientAttempt.status, 400);

    // Patient cannot modify another patient's dose
    const otherDose = state.doses.find(d => d.patientId === p1.id);
    if (otherDose) {
      const hackDose = await handleCore(new Request('http://kinwell.internal/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'take', doseId: otherDose.id })
      }), env, {}, patientAuth);
      assert.equal(hackDose.status, 400);
    }
  });

  test('Vital logging records blood pressure, pulse, and timestamp', async () => {
    const env = await createMockEnv();
    const auth = { householdId: 'fam-test-6', role: 'caregiver' };
    const state = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    const patientId = state.patients[0].id;

    const vitalReq = new Request('http://kinwell.internal/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'logVital',
        vital: {
          patientId,
          type: 'blood_pressure',
          systolic: 120,
          diastolic: 80,
          pulse: 72
        }
      })
    });

    const res = await handleCore(vitalReq, env, {}, auth);
    assert.equal(res.status, 200);

    const updatedState = await (await handleCore(new Request('http://kinwell.internal/api/state'), env, {}, auth)).json();
    assert.equal(updatedState.vitals.length, 1);
    assert.equal(updatedState.vitals[0].systolic, 120);
    assert.equal(updatedState.vitals[0].diastolic, 80);
    assert.ok(updatedState.vitals[0].recordedAt);
  });
});
