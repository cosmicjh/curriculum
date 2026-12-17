import test from 'node:test';
import assert from 'node:assert/strict';
import {harness} from './harness.mjs';

const term='2031-2',settings={options:{gangsa:['가상강사']},limits:[0,1.5,86400]};
const request={term,settings,expectedRevision:0};

test('solver settings use independent allocation terms and atomic revisions',async t=>{
 const h=await harness();t.after(()=>h.close());
 const {cookie}=await h.login();
 const read=async()=>h.api('solverSettings',{term},cookie);
 const save=async changes=>h.api('saveSolverSettings',{...request,...changes},cookie);
 const before=(await h.api('bootstrap')).data;
 assert.deepEqual((await h.sql('SELECT id FROM terms WHERE id=?',term)).results,[]);
 assert.equal((await read()).data,null);
 const absent=await save({expectedRevision:1});
 assert.equal(absent.status,409);assert.equal(absent.code,'SETTINGS_CHANGED');
 const first=await save({});
 assert.equal(first.status,200);
 assert.deepEqual(first.data,{term,revision:1,settings,savedAt:new Date(first.data.savedAt).toISOString()});
 assert.deepEqual((await read()).data,first.data);
 const duplicate=await save({});
 assert.equal(duplicate.status,409);assert.equal(duplicate.code,'SETTINGS_CHANGED');
 const [winner,stale]=(await Promise.all([10,20].map(n=>save({expectedRevision:1,settings:{...settings,limits:[n,0,0]}})))).sort((a,b)=>a.status-b.status);
 assert.equal(winner.data.revision,2);assert.equal(stale.status,409);assert.equal(stale.code,'SETTINGS_CHANGED');
 assert.equal((await save({term:'2031-1'})).data.revision,1);
 assert.deepEqual((await read()).data,winner.data);
 assert.equal((await h.api('bootstrap')).data.revision,before.revision);
});

test('solver settings require an admin for both actions',async t=>{
 const h=await harness();t.after(()=>h.close());
 for(const cookie of ['',(await h.login('teacher')).cookie,(await h.login('student')).cookie]){
  for(const action of ['solverSettings','saveSolverSettings']){
   const r=await h.api(action,request,cookie);
   assert.equal(r.status,401);assert.equal(r.code,'AUTH_REQUIRED');
  }
 }
});

test('solver settings validate terms, versions, shape and serialized byte limit',async t=>{
 const h=await harness();t.after(()=>h.close());
 const {cookie}=await h.login();
 const save=changes=>h.api('saveSolverSettings',{...request,...changes},cookie);
 for(const invalid of ['2031-3',null,['2031-1']]){
  assert.equal((await h.api('solverSettings',{term:invalid},cookie)).status,400);
  assert.equal((await save({term:invalid})).status,400);
 }
 for(const expectedRevision of [undefined,-1,'0',1.5])assert.equal((await save({expectedRevision})).status,400);
 for(const invalid of [null,[],{}, {...settings,workers:4},{...settings,extra:1},
  ...[null,[],1,{workers:4}].map(options=>({...settings,options})),
  ...[null,{},[0,1],[0,1,2,3],[0,'1',2],[null,0,0],[-1,0,0],[0,0,86401]].map(limits=>({...settings,limits}))]){
  assert.equal((await save({settings:invalid})).status,400);
 }
 const value={options:{text:'가'.repeat(80000)},limits:[0,0,0]};
 value.options.text+='a'.repeat(256*1024-Buffer.byteLength(JSON.stringify(value)));
 assert.equal((await save({settings:{...value,options:{text:value.options.text+'a'}}})).status,413);
 assert.equal((await save({settings:value})).status,200);
});
