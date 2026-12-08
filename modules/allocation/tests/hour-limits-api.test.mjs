import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHarness} from './harness.mjs';
import {demoState} from './fixtures/demo.js';

test('the server rejects a teacher submission with a block violation only while enforced',async()=>{
  const state=demoState();
  state.school.grades[1].blockHours=2;
  state.enforceHourLimits=true;
  const h=await createHarness(state);
  try{
    const input=await h.login(),admin=await h.login(true);
    const workspace=async()=>{
      const result=await h.api('/workspace?departmentId=d1','GET',undefined,input);
      assert.equal(result.status,200,result.error);
      return result.data;
    };
    const submit=({parts:[part],revisions,globalRevision})=>{
      part.department.status='submitted';
      return h.api('/sheets/d1','PUT',{part,revision:revisions.d1,globalRevision,operationId:crypto.randomUUID()},input);
    };
    const before=await workspace();
    const denied=await submit(await workspace());
    assert.equal(denied.status,400);
    assert.equal(denied.code,'validation_failed');
    const unchanged=await workspace();
    assert.deepEqual(unchanged.parts,before.parts);
    assert.equal(unchanged.revisions.d1,before.revisions.d1);

    const global={...unchanged.global,enforceHourLimits:false};
    const setting=await h.api('/global','PUT',{global,revision:unchanged.globalRevision,newSheets:[],operationId:crypto.randomUUID()},admin);
    assert.equal(setting.status,200,setting.error);
    const accepted=await submit(await workspace());
    assert.equal(accepted.status,200,accepted.error);
    assert.equal((await workspace()).parts[0].department.status,'submitted');
  }finally{await h.close();}
});

test('submitted sheets allow saving hour limits while class counts remain locked',async()=>{
  const state=demoState();
  state.departments[0].status='submitted';
  const h=await createHarness(state);
  try{
    const admin=await h.login(true);
    const workspace=async()=>{
      const result=await h.api('/workspace?departmentId=d1','GET',undefined,admin);
      assert.equal(result.status,200,result.error);
      return result.data;
    };
    const save=(global,revision)=>h.api('/global','PUT',{global,revision,newSheets:[],operationId:crypto.randomUUID()},admin);
    const before=await workspace();
    const limits={weeklyHours:12,blockHours:2,blockHoursByCode:{B:1}};
    const global=structuredClone(before.global);
    Object.assign(global.school.grades[1],limits);
    const saved=await save(global,before.globalRevision);
    assert.equal(saved.status,200,saved.error);
    const after=await workspace();
    assert.deepEqual(after.global,global);
    assert.deepEqual(after.parts,before.parts);
    assert.deepEqual(after.revisions,before.revisions);

    const changed=structuredClone(after.global);
    changed.school.grades[1].classCount++;
    const locked=await save(changed,after.globalRevision);
    assert.equal(locked.status,400);
    assert.equal(locked.code,'sheet_locked');
    assert.equal((await workspace()).globalRevision,after.globalRevision);
  }finally{await h.close();}
});
