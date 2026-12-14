import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';

function parseCookie(res, name) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return '';
  const match = raw.split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return match || '';
}

function extractCookieMap(res) {
  const map = {};
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  for (const str of setCookies) {
    if (!str) continue;
    const [pair] = str.split(';');
    const eqIdx = pair.indexOf('=');
    if (eqIdx !== -1) {
      map[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
    }
  }
  return map;
}

function cookieString(map) {
  return Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
}

describe('System Tests: Standalone HTTP Server Lifecycle & End-to-End Workflows', () => {
  let tmpDir;
  let port = 45912;

  test('Host Header security: Remote or untrusted host headers are rejected with 403', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kinwell-sys-'));
    const proc = spawn(process.execPath, ['server/local.mjs'], {
      env: { ...process.env, KINWELL_DATA: tmpDir, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit']
    });

    try {
      await Promise.race([
        once(proc.stdout, 'data'),
        once(proc, 'exit').then(() => { throw new Error('Server process exited prematurely'); })
      ]);

      // Request with untrusted Host header using raw http.request
      const status = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: '/',
          method: 'GET',
          headers: { Host: 'malicious-domain.com' }
        }, res => resolve(res.statusCode));
        req.on('error', reject);
        req.end();
      });
      assert.equal(status, 403);
    } finally {
      proc.kill();
      await once(proc, 'exit').catch(() => {});
    }
  });

  test('Static asset delivery and response security headers', async () => {
    port++;
    const proc = spawn(process.execPath, ['server/local.mjs'], {
      env: { ...process.env, KINWELL_DATA: tmpDir, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit']
    });

    try {
      await Promise.race([
        once(proc.stdout, 'data'),
        once(proc, 'exit').then(() => { throw new Error('Server process exited prematurely'); })
      ]);

      // 1. Root / delivers index.html
      const rootRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(rootRes.status, 200);
      assert.match(rootRes.headers.get('content-type'), /text\/html/);
      assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(rootRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(rootRes.headers.get('x-frame-options'), 'SAMEORIGIN');
      const html = await rootRes.text();
      assert.match(html, /<!doctype html>/i);
      assert.match(html, /Kinwell/i);

      // 2. CSS stylesheet
      const cssRes = await fetch(`http://127.0.0.1:${port}/care.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type'), /text\/css/);

      // 3. Accounts client script
      const jsRes = await fetch(`http://127.0.0.1:${port}/accounts.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type'), /text\/javascript/);
    } finally {
      proc.kill();
      await once(proc, 'exit').catch(() => {});
    }
  });

  test('Complete End-to-End User Journey: Caregiver & Patient Multi-User Flow', async () => {
    port++;
    const proc = spawn(process.execPath, ['server/local.mjs'], {
      env: { ...process.env, KINWELL_DATA: tmpDir, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit']
    });

    try {
      await Promise.race([
        once(proc.stdout, 'data'),
        once(proc, 'exit').then(() => { throw new Error('Server process exited prematurely'); })
      ]);

      const caregiverCookies = {};
      const patientCookies = {};

      // 1. Caregiver Registration
      const careRegRes = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'caregiver.sys@kinwell.test',
          password: 'SecureSystemTest2026!',
          name: 'Primary Caregiver',
          role: 'caregiver'
        })
      });
      assert.equal(careRegRes.status, 200);
      Object.assign(caregiverCookies, extractCookieMap(careRegRes));
      assert.ok(caregiverCookies.kw_login);

      // 2. Caregiver Session Handshake
      const careSessRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { cookie: cookieString(caregiverCookies) }
      });
      assert.equal(careSessRes.status, 200);
      Object.assign(caregiverCookies, extractCookieMap(careSessRes));
      assert.ok(caregiverCookies.kw_access);

      // 3. Caregiver adds a custom patient profile
      const addPatientRes = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(caregiverCookies) },
        body: JSON.stringify({
          type: 'savePatient',
          patient: { name: 'Arthur Bennett', relation: 'Grandfather' }
        })
      });
      assert.equal(addPatientRes.status, 200);

      // 4. Caregiver adds a scheduled medication for Arthur
      const stateRes1 = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { cookie: cookieString(caregiverCookies) }
      });
      const state1 = await stateRes1.json();
      const arthur = state1.patients.find(p => p.name === 'Arthur Bennett');
      assert.ok(arthur);

      const addMedRes = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(caregiverCookies) },
        body: JSON.stringify({
          type: 'saveMedication',
          medication: {
            name: 'Metoprolol',
            patientId: arthur.id,
            strength: '50 mg',
            units: 1,
            stock: 60,
            color: 'white',
            rule: { type: 'daily', times: ['08:00', '20:00'] },
            graceMinutes: 60
          }
        })
      });
      assert.equal(addMedRes.status, 200);

      // 5. Caregiver generates an invitation link for Arthur
      const inviteRes = await fetch(`http://127.0.0.1:${port}/api/invite`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(caregiverCookies) },
        body: JSON.stringify({ patientId: arthur.id })
      });
      assert.equal(inviteRes.status, 200);
      const inviteUrl = (await inviteRes.json()).url;
      const inviteToken = inviteUrl.split('#pair=')[1];
      assert.ok(inviteToken);

      // 6. Patient Arthur registers
      const patRegRes = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'arthur.patient@kinwell.test',
          password: 'PatientArthurPassword2026!',
          name: 'Arthur',
          role: 'patient'
        })
      });
      assert.equal(patRegRes.status, 200);
      Object.assign(patientCookies, extractCookieMap(patRegRes));

      // 7. Patient pairs with the invitation token
      const patSessRes = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { cookie: cookieString(patientCookies) }
      });
      Object.assign(patientCookies, extractCookieMap(patSessRes));

      const pairRes = await fetch(`http://127.0.0.1:${port}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(patientCookies) },
        body: JSON.stringify({ token: inviteToken })
      });
      assert.equal(pairRes.status, 200);

      // Refresh patient session post-pairing
      const patRefreshedSess = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { cookie: `kw_login=${patientCookies.kw_login}` }
      });
      Object.assign(patientCookies, extractCookieMap(patRefreshedSess));

      // 8. Patient views their customized dashboard
      const patStateRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { cookie: cookieString(patientCookies) }
      });
      assert.equal(patStateRes.status, 200);
      const patState = await patStateRes.json();
      assert.equal(patState.patients.length, 1);
      assert.equal(patState.patients[0].id, arthur.id);
      assert.ok(patState.medications.some(m => m.name === 'Metoprolol'));

      // 9. Patient takes a dose
      const arthurDose = patState.doses.find(d => d.patientId === arthur.id && (d.status === 'upcoming' || d.status === 'due'));
      assert.ok(arthurDose);

      const takeRes = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(patientCookies) },
        body: JSON.stringify({
          type: 'take',
          doseId: arthurDose.id
        })
      });
      assert.equal(takeRes.status, 200);

      // 10. Patient logs blood pressure vitals
      const vitalRes = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(patientCookies) },
        body: JSON.stringify({
          type: 'logVital',
          vital: {
            patientId: arthur.id,
            type: 'blood_pressure',
            systolic: 124,
            diastolic: 82,
            pulse: 68
          }
        })
      });
      assert.equal(vitalRes.status, 200);

      // 11. Caregiver logs in and verifies updates
      const careStateFinalRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { cookie: cookieString(caregiverCookies) }
      });
      const careStateFinal = await careStateFinalRes.json();
      const updatedDose = careStateFinal.doses.find(d => d.id === arthurDose.id);
      assert.equal(updatedDose.status, 'taken');
      assert.ok(updatedDose.takenAt);

      const updatedMed = careStateFinal.medications.find(m => m.name === 'Metoprolol');
      assert.equal(updatedMed.stock, 59); // Reduced from 60

      const updatedVital = careStateFinal.vitals.find(v => v.patientId === arthur.id);
      assert.ok(updatedVital);
      assert.equal(updatedVital.systolic, 124);
      assert.equal(updatedVital.diastolic, 82);
    } finally {
      proc.kill();
      await once(proc, 'exit').catch(() => {});
    }
  });

  test('Database Persistence: Data survives full server process restart', async () => {
    port++;
    // Start server process 1 and register an account
    let proc = spawn(process.execPath, ['server/local.mjs'], {
      env: { ...process.env, KINWELL_DATA: tmpDir, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit']
    });

    try {
      await Promise.race([
        once(proc.stdout, 'data'),
        once(proc, 'exit').then(() => { throw new Error('Server process exited prematurely'); })
      ]);

      // Register persistence test caregiver
      const reg = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'persist.check@kinwell.test',
          password: 'PersistentPassword2026!',
          name: 'Persistence Checker',
          role: 'caregiver'
        })
      });
      assert.equal(reg.status, 200);
      const cookies = extractCookieMap(reg);

      const sess = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { cookie: cookieString(cookies) }
      });
      Object.assign(cookies, extractCookieMap(sess));

      // Add a uniquely identifiable patient
      const addP = await fetch(`http://127.0.0.1:${port}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieString(cookies) },
        body: JSON.stringify({
          type: 'savePatient',
          patient: { name: 'Persistent Patrick', relation: 'Uncle' }
        })
      });
      assert.equal(addP.status, 200);

      // Kill server process 1
      proc.kill();
      await once(proc, 'exit').catch(() => {});

      // Launch server process 2 pointing to the same KINWELL_DATA
      port++;
      proc = spawn(process.execPath, ['server/local.mjs'], {
        env: { ...process.env, KINWELL_DATA: tmpDir, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'inherit']
      });

      await Promise.race([
        once(proc.stdout, 'data'),
        once(proc, 'exit').then(() => { throw new Error('Server 2 exited prematurely'); })
      ]);

      // Login to restarted server
      const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'persist.check@kinwell.test',
          password: 'PersistentPassword2026!'
        })
      });
      assert.equal(loginRes.status, 200);
      const newCookies = extractCookieMap(loginRes);

      const newSess = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { cookie: cookieString(newCookies) }
      });
      Object.assign(newCookies, extractCookieMap(newSess));

      // Verify that the patient "Persistent Patrick" is still present
      const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`, {
        headers: { cookie: cookieString(newCookies) }
      });
      assert.equal(stateRes.status, 200);
      const state = await stateRes.json();
      const patrick = state.patients.find(p => p.name === 'Persistent Patrick');
      assert.ok(patrick, 'Patient created before server shutdown must persist across restart');
    } finally {
      if (proc) {
        proc.kill();
        await once(proc, 'exit').catch(() => {});
      }
      if (tmpDir) {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });
});
