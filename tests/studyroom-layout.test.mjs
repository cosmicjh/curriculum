import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {seats} from '../assets/studyroom-layout.js';
import {dashboardLayout} from '../src/studyroom.js';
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
 assert.equal((await save({...room,seats:[{...first,id:'1'}]})).error,'좌석 번호는 01–99로 입력하세요.');
 assert.equal((await api('studentInfo',{...submission(),seat:'1'},'')).error,'좌석 QR을 다시 확인하세요.');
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

test('restoring a removed seat is blocked only for the current session',async t=>{
 const h=await harness({studyroom:true});t.after(()=>h.close());
 const {api,teacher}=await setupStudyroom(h);
 const original=submission(),submitted=await api('submit',original,'');
 const change=(change,expectedRecordVersion)=>api('change',{change,expectedRecordVersion,recordId:submitted.data.recordId,requestId:crypto.randomUUID()},teacher.cookie);
 const cancelled=await change('cancel',1);
 assert(cancelled.ok);
 assert((await api('saveLayout',{layout:{...room,seats:[second]},expectedLayoutVersion:1})).ok);
 const before=(await api('export')).data.data;
 const denied=await change('restore',cancelled.data.version);
 assert.deepEqual([denied.status,denied.code],[409,'SEAT_UNKNOWN']);
 assert.deepEqual((await api('submit',original,'')).data,submitted.data);
 assert.deepEqual((await api('export')).data.data,before);
 await h.sql("INSERT INTO sr_sessions(id,date,label,academic_year,schedule_id,starts_at,ends_at,status) SELECT 'past',date(date,'-1 day'),label,academic_year,schedule_id,datetime(starts_at,'-1 day'),datetime(ends_at,'-1 day'),'closed' FROM sr_sessions WHERE id=?",cancelled.data.session_id);
 await h.sql("UPDATE sr_attendance SET session_id='past' WHERE id=?",submitted.data.recordId);
 const restored=await change('restore',cancelled.data.version);
 assert.equal(restored.data.state,'active');
 assert.equal(restored.data.seat,'01');
 assert.deepEqual((await api('dashboard')).data.rows,[]);
});

test('layout retries repeated guard conflicts, bounded exhaustion is atomic',async t=>{
 const h=await studyroomFaultHarness();t.after(()=>h.close());
 const {api,admin}=await setupStudyroom(h);
 const save=count=>api('saveLayout',{layout:room,expectedLayoutVersion:1},admin.cookie,studyroomFault('beforeCommit',count,'D1_ERROR: sr_revision_conflict'));
 const before=(await api('export')).data.data;
 const busy=await save(20);
 assert.deepEqual([busy.status,busy.code,busy.error],[409,'LAYOUT_BUSY','접속이 많아 배치를 저장하지 못했습니다. 다시 저장하세요.']);
 assert.equal(busy.headers.get('X-Test-Studyroom-Commits'),'7');
 assert.deepEqual((await api('export')).data.data,before);
 const saved=await save(4);
 assert.equal(saved.data.layoutVersion,2);
 assert.equal(saved.headers.get('X-Test-Studyroom-Commits'),'5');
});

test('dashboard rereads layout and active rows together after a seat disappears again',async()=>{
 const initial={...room,seats:[first]},status={layoutVersion:1,layout:JSON.stringify(initial)};
 let batches=0,rows=[{seat:'01'}];
 const db={
  all:async()=>rows,
  prepare:(sql,...args)=>({sql,args}),
  async batch(statements){
   batches++;
   assert.equal(statements.length,2);
   assert.match(statements[0].sql,/sr_layouts/);
   assert.match(statements[1].sql,/sr_attendance.*state='active'/);
   assert.deepEqual(statements[1].args,['current']);
   return [{results:[{...status,layoutVersion:3}]},{results:[{seat:'01'}]}];
  }
 };
 assert.deepEqual(await dashboardLayout(db,status,'current'),{layoutVersion:1,layout:initial,rows});
 assert.equal(batches,0);
 rows=[{seat:'01'},{seat:'02'}];
 const fresh=await dashboardLayout(db,status,'current');
 assert.deepEqual(fresh,{layoutVersion:3,layout:initial,rows:[{seat:'01'}]});
 assert(fresh.rows.every(r=>fresh.layout.seats.some(s=>s.id===r.seat)));
 assert.equal(batches,1);
});

test('empty layout table gives a clear error without writing attendance or a layout',async t=>{
 const h=await harness({studyroom:true});t.after(()=>h.close());
 const {api}=await setupStudyroom(h);
 await h.sql('DELETE FROM sr_layouts');
 const before=(await api('export')).data.data;
 for(const op of ['dashboard','settings','studentInfo','submit','change','saveLayout']){
  const result=await api(op,{...submission(),change:'manual',layout:room,expectedLayoutVersion:1});
  assert.deepEqual([result.status,result.code,result.error],[409,'LAYOUT_UNAVAILABLE','좌석 배치가 준비되지 않았습니다. 관리자에게 문의하세요.']);
 }
 assert.deepEqual((await api('export')).data.data,before);
});
