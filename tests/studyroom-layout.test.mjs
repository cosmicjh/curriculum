import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {seats} from '../assets/studyroom-layout.js';
import {harness} from './harness.mjs';
import {setupStudyroom,studyroomFault,studyroomFaultHarness} from './studyroom-fixture.mjs';

const first={id:'01',x:0,y:0},second={id:'02',x:4,y:0};
const room={cols:8,rows:4,seats:[first,second]};
const submission=()=>({studentNumber:'30101',seat:'01',requestId:crypto.randomUUID()});

test('layout seed, authority, validation, occupancy, versioning and export',async t=>{
 const h=await harness({studyroom:true});t.after(()=>h.close());
 const {api,teacher}=await setupStudyroom(h);
 const initial=(await api('dashboard')).data;
 assert.equal(initial.layoutVersion,1);
 assert.deepEqual([initial.layout.cols,initial.layout.rows,initial.layout.seats.length],[32,131,99]);
 assert.deepEqual(initial.layout.seats.map(({id,x,y})=>[id,y+7,x/4+1]),seats);
 const save=(layout,expectedLayoutVersion=1,cookie)=>api('saveLayout',{layout,expectedLayoutVersion,expectedRevision:initial.revision},cookie);
 for(const cookie of ['',teacher.cookie])assert.equal((await save(room,1,cookie)).status,401);
 for(const layout of [
  null,{...room,cols:81},{...room,rows:241},{...room,rows:4.5},{...room,cols:3},
  {...room,seats:[]},{...room,seats:[...initial.layout.seats,first]},
  ...[{id:'01'},{id:'1'},{id:'00'},{id:2},{x:3},{x:5},{x:-1},{y:1},{x:3.5}].map(change=>({...room,seats:[first,{...second,...change}]}))
 ])assert.equal((await save(layout)).status,400);
 assert((await api('submit',submission(),'')).ok);
 for(const seats of [[second],[{...first,id:'03'},second]]){
  const rejected=await save({...room,seats});
  assert.equal(rejected.status,400);assert.match(rejected.error,/01/);
 }
 assert.equal((await save(room)).data.layoutVersion,2);
 const stale=await save(room);
 assert.deepEqual([stale.status,stale.code],[409,'LAYOUT_CONFLICT']);
 const settings=(await api('settings')).data,dashboard=(await api('dashboard')).data;
 for(const data of [settings,dashboard]){
  assert.deepEqual(data.layout,room);assert.equal(data.layoutVersion,2);
 }
 const [r]=dashboard.rows;
 for(const op of ['studentInfo','submit','manual','move']){
  const data={...submission(),seat:'03',studentNumber:'30102'};
  const response=['manual','move'].includes(op)?
   await api('change',{...data,change:op,recordId:r.id,expectedRecordVersion:r.version,expectedSessionId:dashboard.current.id},teacher.cookie):
   await api(op,data,'');
  assert.deepEqual([response.status,response.code,response.error],[409,'SEAT_UNKNOWN','없는 좌석입니다. 교사에게 확인하세요.']);
 }
 assert.deepEqual((await api('dashboard')).data.rows,[r]);
 const exported=(await api('export')).data;
 assert.equal(exported.data.sr_layouts.length,2);
 assert.equal(exported.data.sr_events.filter(e=>e.action==='layout').length,1);
 assert.equal(createHash('sha256').update(JSON.stringify(exported.data)).digest('hex'),exported.sha256);
});

for(const blocked of ['submit','saveLayout','unrelated'])test('layout and submission race, delayed '+blocked,async t=>{
 const h=await studyroomFaultHarness();t.after(()=>h.close());
 const {api,admin}=await setupStudyroom(h);
 const gate=studyroomFault('commitGate'),layout={...room,seats:[second]};
 const save=headers=>api('saveLayout',{layout,expectedLayoutVersion:1},admin.cookie,headers);
 const submit=headers=>api('submit',{...submission(),seat:blocked==='unrelated'?'02':'01'},'',headers);
 const studentFirst=blocked!=='submit';
 const pending=studentFirst?save(gate):submit(gate);
 try{
  await h.waitForCommit();
  assert((await (studentFirst?submit():save())).ok);
 }finally{await h.releaseCommit();}
 const result=await pending;
 assert.equal(result.headers.get('X-Test-Studyroom-Revision-Conflicts'),'1');
 if(blocked==='submit')assert.deepEqual([result.status,result.code],[409,'SEAT_UNKNOWN']);
 else if(blocked==='saveLayout')assert.equal(result.status,400);
 else assert(result.ok);
 const data=(await api('dashboard')).data;
 assert.equal(data.layoutVersion,blocked==='saveLayout'?1:2);
 assert.equal(data.rows.length,studentFirst?1:0);
 assert(data.rows.every(r=>data.layout.seats.some(s=>s.id===r.seat)));
});
