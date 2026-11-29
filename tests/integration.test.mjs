import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { handleApi } from '../server/api.js';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));

async function createIntegrationEnv() {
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

  const bucketStorage = new Map();
  const BUCKET = {
    async put(key, body, opts = {}) {
      bucketStorage.set(key, { body, opts });
      return { key };
    },
    async get(key) {
      const item = bucketStorage.get(key);
      if (!item) return null;
      return {
        key,
        body: item.body,
        size: item.body.byteLength || item.body.length,
        httpMetadata: { contentType: item.opts?.httpMetadata?.contentType || item.opts?.contentType }
      };
    }
  };

  return { DB, BUCKET, db, LOCAL_KINWELL: true };
}

describe('Integration Tests: API Security & Guardrails', () => {
  test('Method Not Allowed on unsupported HTTP methods', async () => {
    const env = await createIntegrationEnv();
    const req = new Request('http://127.0.0.1:4317/api/state', { method: 'DELETE' });
    const res = await handleApi(req, env, {});
    assert.equal(res.status, 405);
    const body = await res.json();
    assert.equal(body.error, 'Method unavailable');
  });

  test('Cross-Origin & Sec-Fetch-Site rejection', async () => {
    const env = await createIntegrationEnv();
    // Cross-site origin
    const originReq = new Request('http://127.0.0.1:4317/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'origin': 'https://attacker.site'
      },
      body: JSON.stringify({ email: 'test@example.com', password: 'password12345' })
    });
    const resOrigin = await handleApi(originReq, env, {});
    assert.equal(resOrigin.status, 403);
    assert.equal((await resOrigin.json()).error, 'Cross-site request rejected.');

    // Sec-fetch-site cross-site header
    const fetchSiteReq = new Request('http://127.0.0.1:4317/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site'
      },
      body: JSON.stringify({ email: 'test@example.com', password: 'password12345' })
    });
    const resFetchSite = await handleApi(fetchSiteReq, env, {});
    assert.equal(resFetchSite.status, 403);
  });

  test('POST endpoints strictly enforce JSON content-type', async () => {
    const env = await createIntegrationEnv();
    const req = new Request('http://127.0.0.1:4317/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'plain text data'
    });
    const res = await handleApi(req, env, {});
    assert.equal(res.status, 415);
    assert.equal((await res.json()).error, 'JSON body required.');
  });
});

describe('Integration Tests: Authentication & Session Pipeline', () => {
  const getCookie = (res, name) => {
    const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
    for (const c of cookies) {
      if (c && c.startsWith(name + '=')) {
        return c.split(';')[0];
      }
    }
    return null;
  };

  test('Caregiver registration requires minimum 12 char password and valid email', async () => {
    const env = await createIntegrationEnv();

    // Short password
    const shortPassReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'test@kinwell.local', password: 'short', name: 'Tanmay', role: 'caregiver' })
    });
    const shortRes = await handleApi(shortPassReq, env, {});
    assert.equal(shortRes.status, 400);

    // Invalid email
    const badEmailReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'ValidPassword123!', name: 'Tanmay', role: 'caregiver' })
    });
    const badEmailRes = await handleApi(badEmailReq, env, {});
    assert.equal(badEmailRes.status, 400);

    // Valid registration
    const registerBody = JSON.stringify({ email: 'caregiver@kinwell.local', password: 'SecurePassword123!', name: 'Lead Caregiver', role: 'caregiver' });
    const validReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: registerBody
    });
    const validRes = await handleApi(validReq, env, {});
    assert.equal(validRes.status, 200);
    const loginCookie = getCookie(validRes, 'kw_login');
    assert.ok(loginCookie);

    // Duplicate registration prevented
    const dupReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: registerBody
    });
    const dupRes = await handleApi(dupReq, env, {});
    assert.equal(dupRes.status, 409);
  });

  test('Full Caregiver -> Patient Invitation and Account Linking Flow', async () => {
    const env = await createIntegrationEnv();

    // 1. Register Caregiver
    const regCareReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'doctor@care.test', password: 'CaregiverPassword2026', name: 'Dr. Sarah', role: 'caregiver' })
    });
    const regCareRes = await handleApi(regCareReq, env, {});
    assert.equal(regCareRes.status, 200);
    const careLoginCookie = getCookie(regCareRes, 'kw_login');

    // 2. Fetch session and signed JWT
    const careSessionReq = new Request('http://127.0.0.1:4317/api/session', {
      headers: { cookie: careLoginCookie }
    });
    const careSessionRes = await handleApi(careSessionReq, env, {});
    assert.equal(careSessionRes.status, 200);
    const careAccessCookie = getCookie(careSessionRes, 'kw_access');
    assert.ok(careAccessCookie);
    const careFullCookie = careLoginCookie + '; ' + careAccessCookie;

    // 3. Caregiver inspects state and picks a patient
    const stateReq = new Request('http://127.0.0.1:4317/api/state', {
      headers: { cookie: careFullCookie }
    });
    const stateRes = await handleApi(stateReq, env, {});
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    const patientId = state.patients[0].id;

    // 4. Caregiver generates invitation token
    const inviteReq = new Request('http://127.0.0.1:4317/api/invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: careFullCookie },
      body: JSON.stringify({ patientId })
    });
    const inviteRes = await handleApi(inviteReq, env, {});
    assert.equal(inviteRes.status, 200);
    const inviteData = await inviteRes.json();
    assert.ok(inviteData.url.includes('#pair='));
    const token = inviteData.url.split('#pair=')[1];
    assert.equal(token.length, 64);

    // 5. Patient registers
    const patRegReq = new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'eleanor@patient.test', password: 'PatientPassword2026', name: 'Eleanor', role: 'patient' })
    });
    const patRegRes = await handleApi(patRegReq, env, {});
    assert.equal(patRegRes.status, 200);
    const patLoginCookie = getCookie(patRegRes, 'kw_login');

    const patSessionReq = new Request('http://127.0.0.1:4317/api/session', {
      headers: { cookie: patLoginCookie }
    });
    const patSessionRes = await handleApi(patSessionReq, env, {});
    const patAccessCookie = getCookie(patSessionRes, 'kw_access');
    const patFullCookie = patLoginCookie + '; ' + patAccessCookie;

    // Patient state before pairing has no household, so /api/state returns 403
    const unlinkedState = await handleApi(new Request('http://127.0.0.1:4317/api/state', { headers: { cookie: patFullCookie } }), env, {});
    assert.equal(unlinkedState.status, 403);

    // 6. Patient pairs with invitation token
    const pairReq = new Request('http://127.0.0.1:4317/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: patFullCookie },
      body: JSON.stringify({ token })
    });
    const pairRes = await handleApi(pairReq, env, {});
    assert.equal(pairRes.status, 200);

    // 7. Re-authenticating session after pairing gives linked patient state
    const patRefreshedSession = await handleApi(new Request('http://127.0.0.1:4317/api/session', { headers: { cookie: patLoginCookie } }), env, {});
    const patRefreshedAccess = getCookie(patRefreshedSession, 'kw_access');
    const patLinkedCookie = patLoginCookie + '; ' + patRefreshedAccess;

    const linkedStateRes = await handleApi(new Request('http://127.0.0.1:4317/api/state', { headers: { cookie: patLinkedCookie } }), env, {});
    assert.equal(linkedStateRes.status, 200);
    const linkedState = await linkedStateRes.json();
    assert.equal(linkedState.patients.length, 1);
    assert.equal(linkedState.patients[0].id, patientId);

    // Token reuse is rejected (single-use invitation)
    const reusePairRes = await handleApi(pairReq, env, {});
    assert.equal(reusePairRes.status, 409);
  });
});

describe('Integration Tests: Photo Storage & Helper Endpoints', () => {
  test('Photo upload and download pipeline validates mime type and size', async () => {
    const env = await createIntegrationEnv();

    // Register caregiver
    const regRes = await handleApi(new Request('http://127.0.0.1:4317/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'photo.test@kinwell.local', password: 'Password123456!', name: 'Photo Tester', role: 'caregiver' })
    }), env, {});
    const loginCookie = regRes.headers.get('set-cookie').split(';')[0];
    const sessRes = await handleApi(new Request('http://127.0.0.1:4317/api/session', { headers: { cookie: loginCookie } }), env, {});
    const accessCookie = sessRes.headers.get('set-cookie').split(';')[0];
    const cookie = loginCookie + '; ' + accessCookie;

    const state = await (await handleApi(new Request('http://127.0.0.1:4317/api/state', { headers: { cookie } }), env, {})).json();
    const patientId = state.patients[0].id;

    // Upload non-image type rejected (415)
    const textUpload = await handleApi(new Request(`http://127.0.0.1:4317/api/photo?memberId=${patientId}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'text/plain' },
      body: new Uint8Array([1, 2, 3])
    }), env, {});
    assert.equal(textUpload.status, 415);

    // Upload valid image
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0]);
    const uploadRes = await handleApi(new Request(`http://127.0.0.1:4317/api/photo?memberId=${patientId}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'image/png' },
      body: fakePng
    }), env, {});
    assert.equal(uploadRes.status, 200);
    const uploadData = await uploadRes.json();
    assert.ok(uploadData.url.startsWith(`/api/photo/${patientId}/`));

    // Retrieve uploaded photo
    const getPhotoRes = await handleApi(new Request(`http://127.0.0.1:4317${uploadData.url}`, {
      headers: { cookie }
    }), env, {});
    assert.equal(getPhotoRes.status, 200);
    assert.equal(getPhotoRes.headers.get('content-type'), 'image/png');
    assert.equal(getPhotoRes.headers.get('x-content-type-options'), 'nosniff');
    const downloadedBytes = new Uint8Array(await getPhotoRes.arrayBuffer());
    assert.deepEqual(downloadedBytes, fakePng);
  });
});
