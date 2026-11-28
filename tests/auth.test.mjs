import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {once} from 'node:events';
import {test} from 'node:test';

test('caregiver and patient JWT lifecycle',async()=>{
  await mkdir('.kinwell',{recursive:true});
  const dir=await mkdtemp('.kinwell/auth-test-');
  const password=randomBytes(32).toString('hex'),port=44781;
  const proc=spawn(process.execPath,['server/local.mjs'],{env:{...process.env,KINWELL_DATA:dir,KINWELL_LOGIN_SECRET:password,PORT:String(port)},stdio:['ignore','pipe','inherit']});
  try{
    await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error('test server failed')})]);
    const api=(name,cookie='',body)=>fetch('http://127.0.0.1:'+port+'/api/'+name,{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const getCookie=r=>r.headers.get('set-cookie').split(';')[0];
    assert.equal((await api('state')).status,401);
    assert.equal((await api('auth/login','',{password:'wrong'})).status,401);
    const grant=getCookie(await api('auth/login','',{password}));
    assert.equal((await api('state',grant)).status,401);
    const session=await api('session',grant);assert.equal((await session.json()).role,'caregiver');
    assert.match(session.headers.get('set-cookie'),/HttpOnly/);
    const access=getCookie(session);assert.equal(access.split('.').length,3);
    const caregiver=grant+'; '+access;
    assert.equal((await api('state',grant+'; kw_access=invalid')).status,401);
    const state=await(await api('state',caregiver)).json(),patientId=state.patients[0].id;
    const invite=await(await api('invite',caregiver,{patientId})).json();
    const pg=getCookie(await api('pair','',{token:invite.url.split('=')[1]}));
    const ps=await api('session',pg);assert.equal((await ps.json()).role,'patient');
    const patient=pg+'; '+getCookie(ps);
    assert.equal((await api('state',pg+'; '+access)).status,401);
    assert.deepEqual((await(await api('state',patient)).json()).patients.map(p=>p.id),[patientId]);
    assert.equal((await api('invite',patient,{patientId})).status,403);
    await api('auth/logout',patient,{});assert.equal((await api('state',patient)).status,401);
    await api('auth/logout',caregiver,{});assert.equal((await api('state',caregiver)).status,401);
  }finally{proc.kill()}
});