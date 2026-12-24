import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {validateModel} from '../shared/timetable-cpsat.js';
import {diagnoseModel} from '../shared/timetable-diagnosis.js';

const teacher='가상교사',other='가상교사2';
const ban=(hours,fields={})=>({grade:'1',cls:'1',subject:'가상과목',teacher,hours,...fields});
const block=(hours,grade='3')=>({grade,block:grade+'A',div:grade+'A1',blockLen:hours,subject:'가상선택',teacher,hours});
const disabled={dailyMin:false,dailyMax:false,firstLastDays:false,subjectOncePerDay:false,teacherAvailability:false,careerFridayFirst:false};
const twoDays=[[0,2],[0,3],[0,5],[3,1],[3,3],[3,6]];

function diagnose(bans,{rules, ...overrides}={},fields={}){
  const input={_type:'시간표_솔버모델',_version:1,teachers:[teacher,other],buja:[],gangsa:[],bans,blocks:[],...fields};
  const {model,options,errors}=validateModel(input,{...overrides,rules:{...disabled,...rules}});
  assert.deepEqual(errors,[]);
  return diagnoseModel(model,options);
}

function expectWarning(warnings,target,reason){
  assert.equal(warnings.length,1);
  assert.equal(warnings[0].target,target);
  assert.match(warnings[0].message,reason);
}

test('daily minimum counts active days and exempts instructors, restricted and unassigned teachers',()=>{
  const opts={calendar:twoDays, dailyMin:2, rules:{dailyMin:true,teacherAvailability:true}};
  expectWarning(diagnose([ban(3)],opts),teacher,/주 3시간.*필요한 4시간/);
  assert.deepEqual(diagnose([ban(4)],opts),[]);
  assert.deepEqual(diagnose([ban(3)],{...opts,rules:{}}),[]);
  assert.deepEqual(diagnose([ban(3)],{...opts,gangsa:[teacher]}),[]);
  const restricted={...opts,teacherAvailability:{[teacher]:twoDays}};
  assert.deepEqual(diagnose([ban(3)],restricted),[]);
  expectWarning(diagnose([ban(3)],{...restricted,rules:{dailyMin:true}}),teacher,/하루 최소/);
});

test('daily maximum sums active days and applies to restricted teachers',()=>{
  const opts={calendar:twoDays,dailyMax:[2,7,7,2,7],rules:{dailyMax:true,teacherAvailability:true},teacherAvailability:{[teacher]:twoDays}};
  expectWarning(diagnose([ban(4)],opts,{blocks:[block(1)]}),teacher,/주 5시간.*최대 시수 합 4시간/);
  assert.deepEqual(diagnose([ban(4)],opts),[]);
  assert.deepEqual(diagnose([ban(5)],{...opts,rules:{}}),[]);
  assert.deepEqual(diagnose([ban(5)],{...opts,gangsa:[teacher]}),[]);
});

test('first and last period minima add together and exempt instructors and restricted teachers',()=>{
  const opts={firstLastDays:{first:[1,2],last:[2,3]},rules:{firstLastDays:true,teacherAvailability:true}};
  expectWarning(diagnose([ban(2)],opts,{teachers:[teacher]}),teacher,/주 2시간.*1·7교시.*3시간/);
  assert.deepEqual(diagnose([ban(3)],opts,{teachers:[teacher]}),[]);
  assert.deepEqual(diagnose([ban(2)],{...opts,rules:{}}),[]);
  assert.deepEqual(diagnose([ban(2)],{...opts,gangsa:[teacher]},{teachers:[teacher]}),[]);
  assert.deepEqual(diagnose([ban(2)],{...opts,teacherAvailability:{[teacher]:twoDays}},{teachers:[teacher]}),[]);
  expectWarning(diagnose([],opts,{teachers:[teacher]}),teacher,/주 0시간.*1·7교시/);
});

test('same-subject daily limit groups class, subject and teacher and honors pair and split options',()=>{
  const opts={calendar:twoDays,rules:{subjectOncePerDay:true}};
  const rows=[ban(2),ban(1)];
  expectWarning(diagnose(rows,opts),'1-1 가상과목 · 가상교사',/주 3시간.*하루 1회.*2시간/);
  assert.deepEqual(diagnose([ban(1),ban(1),ban(1,{teacher:other}),ban(1,{cls:'2'}),ban(1,{subject:'다른 과목'})],opts),[]);
  assert.deepEqual(diagnose(rows,{...opts,rules:{}}),[]);
  assert.deepEqual(diagnose(rows,{...opts,gangsa:[teacher]}),[]);
  assert.deepEqual(diagnose(rows,{...opts,splitSubjects:['가상과목']}),[]);
  assert.deepEqual(diagnose([ban(3,{art:true})],opts),[]);
  expectWarning(diagnose([ban(3,{art:true})],{...opts,rules:{...opts.rules,artSplit:false}}),'1-1 가상과목 · 가상교사',/하루 1회/);
  expectWarning(diagnose([ban(3,{art:true})],{...opts,splitSubjects:[]}),'1-1 가상과목 · 가상교사',/하루 1회/);
  const pair={...opts,pairAllowList:['가상과목']};
  assert.deepEqual(diagnose([ban(4)],pair),[]);
  expectWarning(diagnose([ban(5)],pair),'1-1 가상과목 · 가상교사',/주 5시간.*하루 2회.*4시간/);
});

test('teacher availability counts distinct real times across assigned grades and both lesson types',()=>{
  const opts={rules:{teacherAvailability:true},teacherAvailability:{[teacher]:[[1,4]]}};
  const fields={blocks:[block(1)]};
  const rows=[ban(1),ban(1,{grade:'2'})];
  expectWarning(diagnose(rows,opts,fields),teacher,/주 3시간.*실시간 2개/);
  assert.deepEqual(diagnose([ban(1)],opts,fields),[]);
  expectWarning(diagnose(rows,opts),teacher,/주 2시간.*실시간 1개/);
  assert.deepEqual(diagnose(rows,{...opts,rules:{}},fields),[]);
  assert.deepEqual(diagnose(rows,{...opts,teacherAvailability:{[teacher]:[[0,4],[1,4]]}}),[]);
});

test('exact day hours warn about enabled general teacher and instructor limits',()=>{
  const opts={calendar:twoDays,teacherAvailability:{[teacher]:twoDays},
    teacherDayHours:{[teacher]:[2,null,null,1,null]},rules:{teacherAvailability:true,dailyMax:true},dailyMax:[1,7,7,2,7]};
  expectWarning(diagnose([ban(3)],opts),teacher,/월요일 지정 2시간.*최대 1시간/);
  assert.deepEqual(diagnose([ban(3)],{...opts,rules:{teacherAvailability:true}}),[]);
  assert.deepEqual(diagnose([ban(3)],{...opts,rules:{dailyMax:true}}),[]);
  const instructor={...opts,gangsa:[teacher],gangsaDayCount:{[teacher]:1}};
  expectWarning(diagnose([ban(3)],instructor),teacher,/출근 2일.*상한 1일/);
  assert.deepEqual(diagnose([ban(3)],{...instructor,gangsaDayCount:{}}),[]);
  assert.deepEqual(diagnose([ban(3)],{...instructor,rules:{}}),[]);
});

test('instructor day cap uses the largest active real-time days for the grades taught',()=>{
  const opts={calendar:[[0,2],[2,3],[2,4]],gangsa:[teacher],gangsaDayCount:{[teacher]:1}};
  const fields={blocks:[block(1)]};
  expectWarning(diagnose([ban(3)],opts,fields),teacher,/주 4시간.*상한 1일.*실시간 3개/);
  assert.deepEqual(diagnose([ban(2)],opts,fields),[]);
  assert.deepEqual(diagnose([ban(3)],{...opts,gangsaDayCount:{[teacher]:2}},fields),[]);
  assert.deepEqual(diagnose([ban(3)],{...opts,gangsaDayCount:{}},fields),[]);
  assert.deepEqual(diagnose([ban(3)],{calendar:opts.calendar},fields),[]);
  expectWarning(diagnose([ban(3)],opts),teacher,/실시간 2개/);
});

test('fixed placements count a class subject across teachers and exclude moving lessons',()=>{
  const opts={fixedPlacements:[{grade:'3',subject:'가상과목',cells:[[1,2],[1,3]]}],rules:{careerFridayFirst:true},gangsa:[teacher]};
  const grade={grade:'3'},rows=[ban(2,grade),ban(1,{...grade,teacher:other}),ban(2,{...grade,cls:'2'})];
  expectWarning(diagnose(rows,opts),'3-1 가상과목',/주 3시간.*고정 배치 2칸/);
  assert.deepEqual(diagnose([ban(2,grade),ban(1),ban(2,{...grade,cls:'2'})],opts,{blocks:[{...block(1),subject:'가상과목'}]}),[]);
  assert.deepEqual(diagnose(rows,{...opts,rules:{}}),[]);
  expectWarning(diagnose([ban(2,{...grade,subject:'진로'})],{rules:{careerFridayFirst:true}}),'3-1 진로',/고정 배치 1칸/);
});

test('non-overlap counts the largest division total per subject in each block',()=>{
  const first={...block(1),blockLen:2},second={...first,div:'3A2',subject:'실습',teacher:other};
  const opts={nonOverlapGroups:[{scope:'grade',subjects:['가상선택','실습']}]};
  const rows=[first,second,{...first,div:'3A3'}];
  assert.deepEqual(diagnose([],opts,{blocks:rows}),[]);
  const blocks=[first,second,{...first}];
  const warnings=diagnose([],opts,{blocks});
  expectWarning(warnings,'3학년 3A 블록 · 가상선택, 실습',/최소 3칸.*2칸/);
  assert.equal(warnings[0].rule,'subjectNonOverlap');
  assert.deepEqual(diagnose([],{...opts,rules:{subjectNonOverlap:false}},{blocks}),[]);
});

test('non-overlap calendar bound respects parallel classes and grade scope',()=>{
  const group={scope:'school',subjects:['가상선택','가상과목']};
  const opts={calendar:twoDays,nonOverlapGroups:[{...group,scope:'grade'},group]};
  const rows=[ban(2),ban(2,{teacher:other}),ban(4,{cls:'2'})];
  assert.deepEqual(diagnose(rows,opts,{blocks:[block(2)]}),[]);
  const surplus=[ban(4),ban(3,{subject:'추가',teacher:other})];
  assert.deepEqual(diagnose(surplus,opts,{blocks:[block(3)]}),[]);
  const warnings=diagnose(rows,opts,{blocks:[block(3)]});
  expectWarning(warnings,'전 학년 · 가상선택, 가상과목',/최소 7칸.*6칸/);
  assert.equal(warnings[0].item,1);
});

const root=new URL('./fixtures/timetable-cpsat/',import.meta.url);
const readJson=async(dir,name)=>JSON.parse(await readFile(new URL(`${name}.json`,dir),'utf8'));
for(const entry of await readdir(root,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  const dir=new URL(`${entry.name}/`,root);
  const [input,stages,[solution]]=await Promise.all(['input','stages','checker'].map(name=>readJson(dir,name)));
  // The exporter records a stage 1 placement count and solution, without a status field.
  const solved=solution.expected.ok&&stages.bestPlaced===solution.result.BAN_PLACE.length;
  test(`solved fixture has no diagnosis warnings: ${entry.name}`,{skip:!solved},()=>{
    const {model,options,errors}=validateModel(input.model,input.options);
    assert.deepEqual(errors,[]);
    assert.deepEqual(diagnoseModel(model,options),[]);
  });
}
