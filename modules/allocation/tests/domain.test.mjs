import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as C from '../shared/domain.js';
import * as S from '../shared/state.js';
import * as H from '../shared/hours-import.js';
import * as P from '../shared/print.js';
import * as Reset from '../shared/reset.js';
import {assemble} from '../server/validation.js';
import {demoState,hoursFixture} from './fixtures/demo.js';

test('timetable transfer exports confirmed moving sections with semester and teacher hours',()=>{
  const state=demoState();
  assert.throws(()=>C.timetableTransfer(state),/확정/);
  state.departments[0].status='locked';
  assert.deepEqual(C.timetableTransfer(state),{format:'school-course-allocation-transfer',schemaVersion:1,term:'2026-1',sections:[{grade:'2',subject:'가상국어 과목',code:'A',weeklyHours:3,teachers:[{name:'가상교사1',hours:3}]}]});
});

test('approved shared and workbook stylesheets match the normalized baseline',async()=>{
  const html=(await readFile(new URL('../index.html',import.meta.url),'utf8')).replace(/\r\n/g,'\n'),baseline=JSON.parse(await readFile(new URL('./fixtures/ui-baseline.json',import.meta.url),'utf8'));
  const css=(await readFile('assets/ui.css','utf8'))+(await readFile(new URL('../app/workbook.css',import.meta.url),'utf8'));
  assert.equal(createHash('sha256').update(css.replace(/\r\n/g,'\n')).digest('hex'),baseline.cssSha256);
  assert.doesNotMatch(html,/script\.google|postMessage|gasTransport|pagesBridge/);
});
test('backup roundtrip and per-department partition preserve identifiers and metadata',()=>{
  const state=demoState();state.groups[0].slots[0].importRef={sheetId:'virtual',sectionId:'virtual'};
  const copy=C.assertState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(copy,state);assert.equal(S.departmentPart(copy,'d1').groups[0].slots[0].importRef.sheetId,'virtual');
  assert.equal(C.metrics(copy,'d1').planned,3);assert.equal(C.teacherHours(copy,'teacher-d1'),3);
});
test('over-allocation and cross-department references are rejected',()=>{
  const state=demoState();assert.throws(()=>C.setAssignment(state,'section-d1','teacher-d1',4));
  assert.throws(()=>C.setAssignment(state,'section-d1','teacher-d2',1));
  state.assignments.push({sectionId:'section-d1',teacherId:'teacher-d2',hours:1});assert.throws(()=>C.assertState(state));
});
test('split sections conserve legacy hours and resolve to actual sections',()=>{
  const state=demoState();C.rebuildGroup(state,'group-d1',2,3);
  const group=state.groups[0];assert.equal(C.teacherHours(state,'teacher-d1'),3);assert.equal(group.legacy.length,1);
  C.resolvePool(state,group.id,[{teacherId:'teacher-d1',sectionId:group.slots[0].id,hours:1},{teacherId:'teacher-d1',sectionId:group.slots[1].id,hours:2}]);
  C.assertState(state);assert.equal(group.legacy.length,0);assert.equal(C.teacherHours(state,'teacher-d1'),3);
});
test('submission validation, locking and reopening preserve data',()=>{
  const state=demoState();assert.equal(C.validate(state,'d1').length,0);C.changeStatus(state,'d1','submitted');
  assert.throws(()=>C.setTeacherName(state,'teacher-d1','가상변경'));C.changeStatus(state,'d1','locked');C.changeStatus(state,'d1','draft');C.setTeacherName(state,'teacher-d1','가상변경');
});
test('hour limits sum each teacher’s numeric classes per grade, including legacy hours',()=>{
  const state=demoState(),grade=state.school.grades[1],teacher='teacher-d1';
  Object.assign(grade,{weeklyHours:9,blockHours:3,blockHoursByCode:{B:2}});
  const first=C.addGroup(state,'course-d1','2-1','homeroom',2);
  C.setAssignment(state,first.slots[0].id,teacher,2);
  const course=C.addCourse(state,{deptId:'d1',grade:2,name:'가상 두 번째 과목',baseHours:2});
  const second=C.addGroup(state,course.id,'2-2','homeroom',3);
  C.setAssignment(state,second.slots[0].id,teacher,2);
  assert.equal(C.gradeHourLimits(grade).common,4);
  assert.deepEqual(C.hourLimitIssues(state,'d1'),[]);
  const colleague=C.addTeacher(state,'d1','가상동료');
  const colleagueGroup=C.addGroup(state,'course-d1','2-2','homeroom',1);
  C.setAssignment(state,colleagueGroup.slots[0].id,colleague.id,1);
  assert.deepEqual(C.hourLimitIssues(state,'d1'),[]);
  Object.assign(state.school.grades[0],{weeklyHours:6,blockHours:2});
  const otherGrade=C.addCourse(state,{deptId:'d1',grade:1,name:'가상 1학년 과목',baseHours:2});
  const otherGroup=C.addGroup(state,otherGrade.id,'1-1','homeroom',2);
  C.setAssignment(state,otherGroup.slots[0].id,teacher,2);
  assert.deepEqual(C.hourLimitIssues(state,'d1'),[]);
  C.setAssignment(state,second.slots[0].id,teacher,3);
  C.rebuildGroup(state,second.id,2,2);
  C.assertState(state);
  const [issue]=C.hourLimitIssues(state,'d1');
  assert.deepEqual([issue.type,issue.teacherId,issue.grade,issue.hours,issue.limit],['hour-limit-common',teacher,2,5,4]);
  assert.deepEqual(C.hourLimitIssues(state,'d2'),[]);
  delete grade.blockHours;
  assert.deepEqual(C.hourLimitIssues(state,'d1'),[]);
});
test('block limits allow 2+1 and sum across courses, sub-sections and legacy allocations',()=>{
  const state=demoState(),grade=state.school.grades[1],teacher='teacher-d1';
  Object.assign(grade,{blockHours:4,blockHoursByCode:{A:3}});
  const first=state.groups[0];
  first.slots[0].hours=2;
  C.setAssignment(state,first.slots[0].id,teacher,2);
  const course=C.addCourse(state,{deptId:'d1',grade:2,name:'가상 결합 과목',baseHours:1});
  const second=C.setSectionPlan(state,course.id,{grade:2,label:'2A',kind:'moving'},[{label:'2A1',hours:1},{label:'2A2',hours:1}]);
  C.setAssignment(state,second.slots[0].id,teacher,1);
  assert.deepEqual(C.hourLimitIssues(state,'d1'),[]);
  C.setAssignment(state,second.slots[1].id,teacher,1);
  const summarize=()=>C.hourLimitIssues(state,'d1').map(({type,code,hours,limit})=>[type,code,hours,limit]);
  assert.deepEqual(summarize(),[['hour-limit-block','2A',4,3]]);
  C.rebuildGroup(state,first.id,2,2);
  C.assertState(state);
  assert.deepEqual(summarize(),[['hour-limit-block','2A',4,3]]);
  delete state.school.grades[1].blockHours;
  assert.deepEqual(summarize(),[['hour-limit-block','2A',4,3]]);
  delete state.school.grades[1].blockHoursByCode;
  assert.deepEqual(summarize(),[]);
});
test('optional hour settings validate and roundtrip with legacy backups',()=>{
  const old=demoState(),state=C.clone(old);
  assert.deepEqual(C.assertState(C.upgradeState(old)),old);
  assert.deepEqual(C.hourLimitIssues(old,'d1'),[]);
  assert.equal('enforceHourLimits' in S.globalPart(old),false);
  assert.equal('enforceHourLimits' in assemble(S.globalPart(old),[S.departmentPart(old,'d1')]),false);
  state.school.grades[0]={grade:1,classCount:2,movingCount:0,weeklyHours:0};
  state.school.grades[1]={grade:2,classCount:2,movingCount:27,weeklyHours:60,blockHours:1,blockHoursByCode:{AA:20}};
  state.enforceHourLimits=true;
  assert.equal(C.gradeHourLimits(state.school.grades[0]).common,0);
  assert.equal(C.gradeHourLimits(state.school.grades[1]).common,14);
  const backup=C.assertState(C.upgradeState(state));
  assert.deepEqual(backup,state);
  assert.deepEqual(C.assertState(assemble(S.globalPart(backup),[...S.parts(backup).values()])),state);
  for(const fields of [
    {weeklyHours:-1},{weeklyHours:61},{weeklyHours:'10'},{weeklyHours:1.5},
    {blockHours:0},{blockHours:21},{blockHours:null},{blockHours:'3'},
    {blockHoursByCode:[]},{blockHoursByCode:null},{blockHoursByCode:{C:3}},
    {blockHoursByCode:{'2A':3}},{blockHoursByCode:{A:0}},{blockHoursByCode:{A:21}},
    {blockHoursByCode:{A:'3'}},{weeklyHours:5,blockHours:3}
  ]){
    const invalid=C.clone(old);
    Object.assign(invalid.school.grades[1],fields);
    assert.throws(()=>C.validateSchool(invalid,invalid.school),/2학년/);
    assert.throws(()=>C.assertState(invalid),/2학년/);
  }
  assert.throws(()=>C.assertState({...old,enforceHourLimits:'true'}),/체크 값/);
});
test('hour-limit warnings only block submission and confirmation when enforced',()=>{
  const state=demoState();
  state.school.grades[1].blockHours=2;
  state.enforceHourLimits=false;
  assert.equal(C.hourLimitIssues(state,'d1').length,1);
  assert.deepEqual(C.validate(state,'d1'),[]);
  C.changeStatus(state,'d1','submitted');
  state.enforceHourLimits=true;
  assert.deepEqual(C.validate(state,'d1').map(x=>x.type),['hour-limit-block']);
  assert.throws(()=>C.changeStatus(state,'d1','locked'),/검증 항목/);
  assert.equal(state.departments[0].status,'submitted');
  C.changeStatus(state,'d1','draft');
  assert.throws(()=>C.changeStatus(state,'d1','submitted'),/검증 항목/);
  state.enforceHourLimits=false;
  C.changeStatus(state,'d1','submitted');
  C.changeStatus(state,'d1','locked');
});
test('course-hours JSON import validates student exclusion and preserves other department',()=>{
  const state=demoState(),raw=hoursFixture(),data=H.parse(raw),options=H.defaults(data,state);
  options.sheets[0].courses[0].deptName='가상국어';const result=H.plan(data,state,options);
  assert.equal(result.sectionCount,1);assert.equal(result.total,3);assert.deepEqual(S.departmentPart(result.state,'d2'),S.departmentPart(state,'d2'));
  raw.includesStudentData=true;assert.throws(()=>H.parse(raw));
});
test('course-hours accepts optional incomplete counts and requires both validation flags',()=>{
  const file=hoursFixture(),validation=file.sheets[0].validation;
  let [sheet]=H.parse(file).sheets;
  assert.equal(sheet.complete,true);
  for(const key of ['missingChoices','unassignedStudents'])assert(!Object.hasOwn(sheet,key));
  validation.complete=false;
  assert.equal(H.parse(file).sheets[0].complete,false);
  Object.assign(validation,{missingChoices:3,unassignedStudents:0});
  [sheet]=H.parse(file).sheets;
  assert.equal(sheet.missingChoices,3);
  assert.equal(sheet.unassignedStudents,0);
  for(const key of ['hardConstraintsPassed','coupledCohortsPassed','complete']){
    const original=validation[key];
    validation[key]=key==='complete'?'false':false;
    assert.throws(()=>H.parse(file),/배정 제약과 2\+1 결합 검증/);
    validation[key]=original;
  }
  for(const key of ['missingChoices','unassignedStudents']){
    const original=validation[key];
    validation[key]=Number.MAX_SAFE_INTEGER;
    assert.equal(H.parse(file).sheets[0][key],Number.MAX_SAFE_INTEGER);
    for(const value of [-1,1.5,'3',null,Number.MAX_SAFE_INTEGER+1,1e100]){
      validation[key]=value;
      assert.throws(()=>H.parse(file),/미배정/);
    }
    validation[key]=original;
  }
});
test('reset, CSV escaping and blank/current SVG print remain available',()=>{
  const state=demoState();state.teachers[0].name='=가상수식';assert.match(C.csv(state,'d1'),/'=가상수식/);
  assert.match(P.blankFormSvg(state,'d1'),/<svg/);assert.match(P.currentFormSvg(state,'d1',true),/가상수식/);
  const reset=Reset.apply(state,'hours','d1');assert.equal(C.teacherHours(reset.state,'teacher-d1'),0);assert.equal(C.teacherHours(reset.state,'teacher-d2'),3);
});

test('section import proposes the single valid existing weekly-hours value',()=>{
  const state=demoState(),file=hoursFixture();
  file.sheets[0].courses[0].courseName=state.courses[0].name;
  state.courses[0].baseHours=4;
  const data=H.parse(file);
  assert.equal(data.sheets[0].courses[0].hours,3);
  assert.equal(H.defaults(data,state).sheets[0].courses[0].hours,4);
});

test('section import without a grade uses the file hours',()=>{
  const state=demoState(),file=hoursFixture();
  file.sheets[0].grade=null;
  file.sheets[0].courses[0].courseName=state.courses[0].name;
  state.courses[0].baseHours=4;
  assert.equal(H.defaults(H.parse(file),state).sheets[0].courses[0].hours,3);
});

test('optional request fields validate and round-trip with older backups',()=>{
  const legacy=demoState(),copy=C.assertState(JSON.parse(JSON.stringify(legacy)));
  const global=S.globalPart(copy);
  assert(!Object.hasOwn(global,'requestsOpen'));
  assert.deepEqual(assemble(global,[...S.parts(copy).values()]),legacy);
  assert(!Object.hasOwn(copy.departments[0],'request'));
  for(const value of [null,'true',1]){
    const invalid={...legacy,requestsOpen:value};
    assert.throws(()=>C.assertState(invalid),/체크 값/);
  }
  for(const value of [null,2000,'가'.repeat(2001)]){
    const invalid=C.clone(legacy);invalid.departments[0].request=value;
    assert.throws(()=>C.assertState(invalid),/2,000자 이하/);
  }
  copy.requestsOpen=true;copy.departments[0].request='가'.repeat(2000);
  const updated=C.assertState(JSON.parse(JSON.stringify(copy)));
  assert.equal(S.globalPart(updated).requestsOpen,true);
  assert.equal(S.departmentPart(updated,'d1').department.request,copy.departments[0].request);
});

test('optional entry notice survives backup and global assembly with a 2,000 character limit',()=>{
  const legacy=demoState();
  assert(!Object.hasOwn(S.globalPart(legacy),'notice'));
  assert.deepEqual(assemble(S.globalPart(legacy),[...S.parts(legacy).values()]),legacy);
  for(const notice of [null,2000,'가'.repeat(2001)])assert.throws(()=>C.assertState({...legacy,notice}),/2,000자 이하/);
  for(const notice of ['', '가'.repeat(2000)]){
    const backup=C.assertState(C.upgradeState(JSON.parse(JSON.stringify({...legacy,notice}))));
    assert.deepEqual(assemble(S.globalPart(backup),[...S.parts(backup).values()]),backup);
  }
});

test('requests fill the current print box and leave the blank print box empty',()=>{
  const state=demoState(),request='가상 요청 <검토>\n'+'가'.repeat(1900);
  state.departments[0].request=request;
  state.departments[0].status='locked';
  const current=P.currentFormSvg(state,'d1'),blank=P.blankFormSvg(state,'d1');
  assert.match(current,/<title>가상국어 교과 시수배당표<\/title>/);
  assert.match(blank,/<title>가상국어 교과 시수배당표<\/title>/);
  assert.match(current,/>요청사항<\/text>[\s\S]*>가상 요청 &lt;검토&gt;<\/text>/);
  assert.equal((current.match(/가{3,}/g)||[]).join('').length,1900);
  assert.match(blank,/>요청사항<\/text>/);
  assert.doesNotMatch(blank,/참고사항|가상 요청/);
  assert.doesNotMatch(C.csv(state,'d1'),/가상 요청/);
  assert.doesNotMatch(JSON.stringify(C.timetableTransfer(state)),/가상 요청/);
});

test('filled print fits all request lines in a single landscape A4 SVG',()=>{
  const state=demoState();
  state.departments[0].request=Array.from({length:50},(_,index)=>'가상 확인 항목 '+(index+1)).join('\n');
  const svg=P.currentFormSvg(C.assertState(state),'d1');
  assert.equal((svg.match(/<svg\b/g)||[]).length,1);
  assert.match(svg,/개설 과목/);
  assert.match(svg,/viewBox="0 0 2810 1900" width="281mm" height="190mm"/);
  assert(Number(svg.match(/data-content-bottom="([^"]+)"/)[1])<=1900);
  assert.match(svg,/<rect class="print-table-outline" x="0" y="[^"]+" width="2810"/);
  assert.doesNotMatch(svg,/transform="[^"]*scale/);
  const lines=[...svg.matchAll(/>가상 확인 항목 (\d+)<\/text>/g)];
  assert.deepEqual(lines.map(match=>Number(match[1])),Array.from({length:50},(_,index)=>index+1));
});
