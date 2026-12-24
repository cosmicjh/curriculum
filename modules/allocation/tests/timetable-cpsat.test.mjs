// Regenerate only with synthetic data:
// timetable-solver\runtime\python.exe timetable-solver/tools/export_golden.py
// Python's pybind builder and the WASM JS builder emit different default fields and
// term order. Compare normalized protobuf JSON, retaining variable indexes, names,
// domains, coefficients, enforcement, objectives and hints (not just counts).
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import * as api from 'or-tools-wasm/cp-sat';
import {validateModel,buildStage,solveTimetable,scoreBounds} from '../shared/timetable-cpsat.js';
import {checkTimetable} from '../shared/timetable-checker.js';
import {POLICY_RULES,coupledSectionGroups,parameterDefaults,resultParameters} from '../shared/timetable-rules.js';
api.setCloudNoticeEnabled(false);
after(async()=>api.terminateLoadedRuntimeThreads());
const root=new URL('./fixtures/timetable-cpsat/',import.meta.url);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const sort=xs=>xs.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'));
export function normalizeProto(value){
  const walk=(v,k='')=>{
    if(Array.isArray(v))return v.map(x=>walk(x));
    if(v&&typeof v==='object'){
      const out={};for(const name of Object.keys(v).sort()){
        const item=walk(v[name],name);
        if(item===undefined||item===0||item===false||item===''||(Array.isArray(item)&&!item.length))continue;
        out[name]=item;
      }
      if(v.vars&&v.coeffs){const terms=v.vars.map((x,i)=>[Number(x),Number(v.coeffs[i])]).filter(([,c])=>c!==0).sort((a,b)=>a[0]-b[0]);if(terms.length){out.vars=terms.map(x=>x[0]);out.coeffs=terms.map(x=>x[1]);}else{delete out.vars;delete out.coeffs;}}
      if(k==='solutionHint'){const terms=v.vars.map((x,i)=>[Number(x),Number(v.values[i])]).sort((a,b)=>a[0]-b[0]);out.vars=terms.map(x=>x[0]);out.values=terms.map(x=>x[1]);}
      if(out.exprs)sort(out.exprs);
      if(k==='objective'&&!out.scalingFactor)out.scalingFactor=1;
      if(out.literals)out.literals.sort((a,b)=>a-b);
      if(out.enforcementLiteral)out.enforcementLiteral.sort((a,b)=>a-b);
      if(out.constraints)sort(out.constraints);
      return out;
    }
    if(typeof v==='bigint'||(typeof v==='string'&&/^-?\d+$/.test(v))){const n=BigInt(v);return n>=BigInt(Number.MIN_SAFE_INTEGER)&&n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):String(n);}return v;
  };return walk(value);
}
const switchedRules=new Set();
for(const name of (await readdir(root,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name)){
  const dir=new URL(`${name}/`,root),input=await json(new URL('input.json',dir)),v=validateModel(input.model,input.options),stages=await json(new URL('stages.json',dir));
  for(const [id,enabled] of Object.entries(v.options.rules??{}))if(enabled===false)switchedRules.add(id);
  let prior;try{prior=await json(new URL('warm-start.json',dir));}catch(e){if(e.code!=='ENOENT')throw e;}
  const strict=new Map(Object.entries(await json(new URL('strict-hint.json',dir))));
  test(`Python proto parity: ${name}`,async t=>{
    assert.deepEqual(v.errors,[]);
    for(const stage of ['0','1','2','2.5']){
      const b=buildStage(v.model,v.options,api,{stage,...stages,hint:stage==='2'||stage==='2.5'?strict:new Map(),warmStart:stage==='1'?prior:undefined});
      const expected=await json(new URL(`${stage}.json`,dir));
      const bytes=await api.CpSat.createModel(b.cm.modelProto),golden=await readFile(new URL(`${stage}.bin`,dir));
      if(!Buffer.from(bytes).equals(golden))t.diagnostic(`stage ${stage}: serialization differs; comparing normalized protobuf fields`);
      assert.deepEqual(normalizeProto(b.cm.modelProto),normalizeProto(expected),`${name} stage ${stage}`);
      if(stage==='1'&&prior)assert.deepEqual(b.warmStart,await json(new URL('warm-stats.json',dir)));
    }
  });
  test(`Python checker parity: ${name}`,async()=>{
    const cases=await json(new URL('checker.json',dir));assert.equal(cases[0].expected.ok,true);
    for(const c of cases)assert.deepEqual(checkTimetable(v.model,c.result,v.options),c.expected);
  });
}
test('checked days require actual lessons and only search may relax the guarantee',async()=>{
  const dir=new URL('availability-days/',root),input=await json(new URL('input.json',dir));
  const {model,options}=validateModel(input.model,input.options),teacher='가상교사';
  const [{result}]=await json(new URL('checker.json',dir));
  assert.ok(checkTimetable(model,result,options).ok);
  const home=result.BAN_PLACE.find(r=>r.t===teacher);
  for(const r of [...result.SEC_PLACE,...result.blockSlots])Object.assign(r,{d:home.d,p:5-home.p});
  assert.deepEqual(checkTimetable(model,result,options).errors,['배치 가능 요일 수업 없음']);
  const off={rules:{teacherAvailability:false,dailyMin:false,firstLastDays:false}};
  const instructors={gangsa:model.teachers};
  const zero={teacherDayHours:{[teacher]:[0,null,null,null,null]}};
  const single={...input.model,bans:[]};
  assert.deepEqual(validateModel(model,{...options,...zero}).errors,['가상교사 월요일: 체크한 요일의 수업 시간은 0으로 지정할 수 없습니다.']);
  assert.deepEqual(validateModel(single,options).errors,['가상교사: 체크한 요일 수가 주 시수를 초과합니다.']);
  for(const override of [off,instructors]){
    const relaxed={...options,...override};
    assert.deepEqual(validateModel(single,{...relaxed,...zero}).errors,[]);
    assert.ok(checkTimetable(model,{...result,scores:override.gangsa?{}:result.scores},relaxed).ok);
  }
  const searchOnly={availabilityExempt:[teacher]};
  const probe=await solveTimetable(single,options,api,{limits:[5,0,0],workers:1,searchOnly});
  assert.equal(probe.status,'SUCCESS');
  assert.ok(!Object.hasOwn(probe.options,'availabilityExempt')&&!Object.hasOwn(probe.options,'searchOnly'));
});

test('non-overlap validates drafts, matches Python errors and uses displayed periods',async()=>{
  const dir=new URL('non-overlap/',root),input=await json(new URL('input.json',dir));
  const {model,options}=validateModel(input.model,input.options);
  for(const {options:override,errors} of await json(new URL('validation.json',dir))){
    assert.deepEqual(validateModel(input.model,{...input.options,...override}).errors,errors);
  }
  const off={subjectNonOverlap:false};
  for(const subjects of [[],['배당 없음']]){
    const nonOverlapGroups=[{scope:'grade',subjects}],settings={...options,nonOverlapGroups};
    const draft=validateModel(model,settings,undefined,{draft:true});
    assert.deepEqual(draft.errors,[]);
    assert.deepEqual(draft.options.nonOverlapGroups,nonOverlapGroups);
    assert.deepEqual(validateModel(model,{...settings,rules:off}).errors,[]);
  }
  const cases=await json(new URL('checker.json',dir));
  for(const {result} of cases.slice(-2)){
    assert.deepEqual(checkTimetable(model,result,options).errors,['과목 시간 겹침']);
    assert(checkTimetable(model,result,{...options,rules:off}).ok);
  }
  const empty=resultParameters(model,{nonOverlapGroups:[],rules:{dailyMin:false,subjectNonOverlap:true}});
  assert.deepEqual(empty,{rules:{dailyMin:false}});
  const result=await solveTimetable(input.model,input.options,api,{limits:[5,0,0],workers:1});
  assert.equal(result.status,'SUCCESS');
  assert.deepEqual(result.options.nonOverlapGroups,input.options.nonOverlapGroups);
});

test('non-overlap separates homeroom subjects by grade or school',async()=>{
  const teachers=['가상교사1','가상교사2'];
  async function status({grade='1',subject='수학',scope='grade',subjectNonOverlap=true}={}){
    const model={_type:'시간표_솔버모델',_version:1,teachers,buja:[],gangsa:[],blocks:[],
      classes:grade==='1'?{1:2}:{1:1,3:1},bans:[
        {grade:'1',cls:'1',teacher:teachers[0],subject:'국어',hours:1},
        {grade,cls:grade==='1'?'2':'1',teacher:teachers[1],subject,hours:1},
      ]};
    const options={calendar:[[0,4]],rules:{firstLastDays:false,dailyMin:false,subjectNonOverlap},
      nonOverlapGroups:[{scope,subjects:['국어','수학']}]};
    return (await solveTimetable(model,options,api,{limits:[5,0,0],workers:1})).status;
  }
  assert.equal(await status(),'INFEASIBLE');
  assert.equal(await status({subjectNonOverlap:false}),'SUCCESS');
  assert.equal(await status({subject:'국어'}),'SUCCESS');
  assert.equal(await status({grade:'3'}),'SUCCESS');
  assert.equal(await status({grade:'3',scope:'school'}),'INFEASIBLE');
});

test('teacher day-hours share Python input errors and checker violations',async()=>{
  const dir=new URL('teacher-day-hours/',root),input=await json(new URL('input.json',dir));
  const {model,options}=validateModel(input.model,input.options);
  for(const {options:override,errors} of await json(new URL('validation.json',dir))){
    assert.deepEqual(validateModel(input.model,{...input.options,...override}).errors,errors,JSON.stringify(override));
  }
  for(const {options:override,result,expected} of await json(new URL('rule-checks.json',dir))){
    assert.deepEqual(checkTimetable(model,result,{...options,...override}),expected);
  }
  const result=await solveTimetable(input.model,{...input.options,teacherDayHours:{가상강사:Array(5).fill(null)}},api,{limits:[5,0,0],workers:1});
  assert.equal(result.status,'SUCCESS');
  assert.equal(Object.hasOwn(result.options,'teacherDayHours'),false);
});
const paramDir=new URL('rule-params/',root);
const params=await json(new URL('input.json',paramDir));
const paramsOff={...params.options,rules:{teacherAvailability:false}};
for(const [id,enabled] of Object.entries(paramsOff.rules))if(enabled===false)switchedRules.add(id);

test('Python proto parity when teacher availability is disabled',async()=>{
  const {model,options,errors}=validateModel(params.model,paramsOff);
  assert.deepEqual(errors,[]);
  const b=buildStage(model,options,api);
  const expected=await json(new URL('availability-off.json',paramDir));
  assert.deepEqual(normalizeProto(b.cm.modelProto),normalizeProto(expected));
});

test('Python parity for rule parameter input errors and isolated checker violations',async()=>{
  const {model,options}=validateModel(params.model,params.options);
  for(const c of await json(new URL('validation.json',paramDir))){
    assert.deepEqual(validateModel(params.model,{...params.options,...c.options}).errors,c.errors,JSON.stringify(c.options));
  }
  for(const c of await json(new URL('rule-checks.json',paramDir))){
    assert.deepEqual(checkTimetable(model,c.result,{...options,...c.options}),c.expected,JSON.stringify(c.options));
  }
  const [{result:valid}]=await json(new URL('checker.json',paramDir));
  const invalid=structuredClone(valid);Object.assign(invalid.BAN_PLACE[0],{d:2,p:7});
  assert.ok(checkTimetable(model,invalid,options).errors.includes('수업 시간 범위'));
  const hinted=buildStage(model,options,api,{warmStart:invalid}).cm.modelProto.solutionHint;
  const previous=buildStage(model,options,api,{warmStart:valid}).cm.modelProto.solutionHint;
  assert.ok(hinted.vars.length<previous.vars.length);
});

test('new cell settings reject duplicates and legacy block bans normalize them',()=>{
  const cells=[[4,1],[4,1]];
  const cases=[
    [{calendar:cells},'수업 칸은 중복 없는'],
    [{leadExclusion:{cells,exceptSubjects:[]}},'부장 제외 칸과 예외'],
    [{fixedPlacements:[{grade:'3',subject:'지정',cells}]},'고정 배치의 학년'],
    [{teacherAvailability:{가상부장:cells}},'교사별 배치 가능 칸은'],
  ];
  for(const [overrides,prefix] of cases){
    assert.ok(validateModel(params.model,{...params.options,...overrides}).errors.some(e=>e.startsWith(prefix)),prefix);
  }
  const blockTimeBan={'3A':[[4,1],[1,2],[4,1]]};
  const {options,errors}=validateModel(params.model,{...params.options,blockTimeBan});
  assert.deepEqual(errors,[]);
  assert.deepEqual(options.blockTimeBan,{'3A':[[4,1],[1,2]]});
  assert.equal(blockTimeBan['3A'].length,3);
});

test('explicit 2+1 subjects require three hours in each class and teacher group',()=>{
  const raw=structuredClone(params.model),o=params.options;
  const row=raw.bans.find(r=>r.subject==='실습');
  row.hours=1;
  raw.bans.push({...row,hours:2});
  assert.deepEqual(validateModel(raw,o).errors,[]);
  raw.bans.at(-1).teacher='가상교사';
  const error='실습: 2+1 과목의 학급·교사별 반수업은 주 3시간이어야 합니다.';
  assert.deepEqual(validateModel(raw,o).errors,[error]);
  const disabled={...o,rules:{artSplit:false}};
  assert.deepEqual(validateModel(raw,disabled).errors,[]);
  for(const splitSubjects of [['없는 과목'],'실습']){
    assert.deepEqual(validateModel(raw,{...disabled,splitSubjects}).errors,['2+1 과목은 반수업 과목명 배열이어야 합니다.']);
  }
  const {splitSubjects,...inherited}=o;
  row.art=true;
  assert.deepEqual(validateModel(raw,inherited).errors,[]);
  assert.ok(!parameterDefaults(raw).splitSubjects.includes('실습'));
});

test('default 2+1 splits eligible art subjects and leaves a one-hour career subject alone',async()=>{
  const teacher='가상강사';
  const ban=(subject,hours,art)=>({grade:'3',cls:'1',subject,teacher,hours,art});
  const model={...params.model,teachers:[teacher],gangsa:[teacher],buja:[],classes:{3:1},blocks:[],
    bans:[ban('가상진로',1,true),ban('가상미술',1,true),ban('가상미술',2,false),ban('일반과목',27,false)]};
  assert.deepEqual(parameterDefaults(model).splitSubjects,['가상미술']);
  const result=await solveTimetable(model,{},api,{limits:[5,0,0],workers:1});
  assert.equal(result.status,'SUCCESS');
  assert.equal(result.checker.ok,true);
  assert.deepEqual(result.BAN_PLACE.filter(row=>row.sub==='가상진로').map(row=>[row.d,row.p]),[[4,1]]);
  const art=result.BAN_PLACE.filter(row=>row.sub==='가상미술');
  assert.deepEqual([...new Set(art.map(row=>row.d))].map(day=>art.filter(row=>row.d===day).length).sort(),[1,2]);
  assert.equal(Object.hasOwn(result.options,'splitSubjects'),false);
});

test('only a cause probe preserves the original 2+1 exemption when the rule is off',async()=>{
  const teacher='가상교사',subject='가상미술';
  const model={...params.model,teachers:[teacher],gangsa:[],buja:[],classes:{1:1},blocks:[],
    bans:[{grade:'1',cls:'1',subject,teacher,hours:3,art:true}]};
  const options={calendar:[[0,2],[0,3],[1,2]],rules:Object.fromEntries(POLICY_RULES.map(({id})=>[id,id==='subjectOncePerDay']))};
  const execution={limits:[5,0,0],workers:1};
  const probe=await solveTimetable(model,options,api,{...execution,searchOnly:{splitExempt:[subject]}});
  assert.equal(probe.stages[1].status,'OPTIMAL');
  assert.equal(probe.checker.ok,null);
  assert.ok(!Object.hasOwn(probe.options,'searchOnly'));
  assert.ok(!Object.hasOwn(probe.options,'splitExempt'));
  const ordinary=await solveTimetable(model,options,api,execution);
  assert.equal(ordinary.status,'INFEASIBLE');
  const enabled=await solveTimetable(model,{...options,rules:{...options.rules,artSplit:true}},api,execution);
  assert.equal(enabled.status,'SUCCESS');
  assert.equal(enabled.checker.ok,true);
  assert.ok(!Object.hasOwn(enabled.options,'searchOnly'));
});

test('checker requires three placed lessons only for an enabled explicit split subject',()=>{
  const raw={...params.model,teachers:['가상강사'],gangsa:['가상강사'],buja:[],classes:{1:1},blocks:[],
    bans:[{grade:'1',cls:'1',subject:'실습',teacher:'가상강사',hours:2,art:true}]};
  const {model,options,errors}=validateModel(raw,{calendar:[[0,2],[0,3]]});
  assert.deepEqual(errors,[]);
  const result={BAN_PLACE:[2,3].map(p=>({g:'1',cls:'1',sub:'실습',t:'가상강사',d:0,p,rowId:'bans:0'})),scores:{}};
  assert.equal(checkTimetable(model,result,options).ok,true);
  const explicit={...options,splitSubjects:['실습']};
  assert.deepEqual(checkTimetable(model,result,explicit).errors,['지정 과목 2+1 연강']);
  assert.equal(checkTimetable(model,result,{...explicit,rules:{artSplit:false}}).ok,true);
});

test('daily limit conflicts require an assigned regular teacher without active availability',async()=>{
  const {model:instructor}=await json(new URL('small/input.json',root));
  const dailyMax=[1,1,1,1,1];
  assert.deepEqual(validateModel(instructor,{dailyMax}).errors,[]);
  const model={...instructor,gangsa:[]};
  assert.deepEqual(validateModel({...model,blocks:[]},{dailyMax}).errors,[]);
  const calendar=[[0,2],[1,2]],options={calendar,dailyMax:[1,2,0,0,0]};
  const conflict=['월요일: 하루 최소 시수가 요일별 최대 시수보다 큽니다.'];
  assert.deepEqual(validateModel(model,options).errors,conflict);
  for(const rule of ['dailyMin','dailyMax'])assert.deepEqual(validateModel(model,{...options,rules:{[rule]:false}}).errors,[]);
  assert.deepEqual(validateModel(model,{calendar,dailyMax:[2,2,0,0,0]}).errors,[]);
  const restricted={...options,teacherAvailability:{[model.teachers[0]]:[[1,2]]}};
  assert.deepEqual(validateModel(model,restricted).errors,[]);
  assert.deepEqual(validateModel(model,{...restricted,rules:{teacherAvailability:false}}).errors,conflict);
  const another='다른 일반교사',withIdle={...model,teachers:[...model.teachers,another]};
  assert.deepEqual(validateModel(withIdle,restricted).errors,[]);
  const withAssigned={...withIdle,blocks:[...withIdle.blocks,{...withIdle.blocks[0],teacher:another,div:'2A2'}]};
  assert.deepEqual(validateModel(withAssigned,restricted).errors,conflict);
});

test('availability exempts that teacher from daily minimum and first/last limits only',async()=>{
  const teacher='가상교사',instructor='가상강사';
  const ban=(subject,name,hours)=>({grade:'1',cls:'1',subject,teacher:name,hours});
  const raw={...params.model,teachers:[teacher,instructor],buja:[],gangsa:[instructor],classes:{1:1},blocks:[],
    bans:[ban('반수업 A',teacher,1),ban('반수업 B',teacher,1),ban('강사 수업',instructor,2)]};
  const options={calendar:[[0,1],[0,7],[1,1],[1,7]],dailyMin:2,dailyMax:[1,2,0,0,0],
    teacherAvailability:{[teacher]:[[1,1],[1,7]]},weights:{over4:-3,firstlast:7,lunch:4,run3:5}};
  const {model,errors}=validateModel(raw,options);assert.deepEqual(errors,[]);
  const result=await solveTimetable(raw,options,api,{limits:[5,5,5],workers:1});
  assert.equal(result.status,'SUCCESS');
  assert.equal(result.adoptedStage,'2.5');
  assert.deepEqual(result.BAN_PLACE.filter(r=>r.t===teacher).map(r=>[r.d,r.p]).sort(),[[1,1],[1,7]]);
  assert.deepEqual(result.checker,{ok:true,status:'검증 통과',errors:[],scores:{[teacher]:-14}});
  const [lo,hi]=scoreBounds(options.weights,2,options);
  assert.ok(lo<=result.scores[teacher]&&result.scores[teacher]<=hi);
  assert.deepEqual(checkTimetable(model,result,{...options,rules:{dailyMin:false,firstLastDays:false}}),result.checker);
  assert.deepEqual(checkTimetable(model,result,{...options,rules:{teacherAvailability:false}}).errors,
    ['일반교사 1·7교시 일수','일반교사 요일별 시수']);
  const lowMax={...options,dailyMax:[1,1,0,0,0]};
  assert.ok(checkTimetable(model,result,lowMax).errors.includes('일반교사 요일별 시수'));
  assert.equal((await solveTimetable(raw,lowMax,api,{limits:[5,0,0],workers:1})).status,'INFEASIBLE');
  for(const rule of ['dailyMin','firstLastDays']){
    const strict={...options,dailyMax:[2,2,0,0,0],rules:{teacherAvailability:false,[rule]:false}};
    assert.equal((await solveTimetable(raw,strict,api,{limits:[5,0,0],workers:1})).status,'INFEASIBLE',rule);
  }
});

test('out-of-calendar result rows are rejected and excluded from checker counts',async()=>{
  const {model,options}=validateModel(params.model,params.options);
  const [{result}]=await json(new URL('checker.json',paramDir));
  for(const [kind,index,error] of [
    ['BAN_PLACE',result.BAN_PLACE.findIndex(r=>r.sub==='실습'),'수업 시간 범위'],
    ['SEC_PLACE',0,'수업 시간 범위'],['blockSlots',0,'블록 시간 범위'],
  ]){
    const missing=structuredClone(result);missing[kind].splice(index,1);
    const partial=checkTimetable(model,missing,options);
    for(const [d,p] of [[5,2],[2,7],[0,8]]){
      const invalid=structuredClone(result);Object.assign(invalid[kind][index],{d,p});
      assert.deepEqual(checkTimetable(model,invalid,options),{...partial,errors:[...partial.errors,error].sort()});
    }
  }
});

test('changed calendar and parameters solve and round trip through result settings',async()=>{
  const result=await solveTimetable(params.model,{...params.options,startLimit:5},api,{limits:[10,5,5],workers:1});
  assert.equal(result.status,'SUCCESS',JSON.stringify(result.checker));
  assert.equal(result.checker.ok,true);assert.equal(result.BAN_PLACE.length,31);
  assert.deepEqual(result.options.calendar,params.options.calendar);
  for(const k of ['leadExclusion','firstLastDays','dailyMin','dailyMax','splitSubjects','fixedPlacements','teacherAvailability'])assert.deepEqual(result.options[k],params.options[k]);
  assert.equal(checkTimetable(validateModel(params.model).model,result).ok,true);
});

test('Python proto fixtures switch off every policy rule',()=>{
  assert.deepEqual([...switchedRules].sort(),POLICY_RULES.map(r=>r.id).sort());
});

const ruleCases=await json(new URL('checker-rules.json',root));
for(const c of ruleCases)test(`Python isolated checker rejection: ${c.name}`,()=>{
  assert.equal(c.validExpected.ok,true);
  assert.deepEqual(c.invalidExpected.errors,[c.rule]);
  assert.equal(c.invalidExpected.ok,false);
  assert.deepEqual(checkTimetable(c.model,c.valid,c.options),c.validExpected);
  assert.deepEqual(checkTimetable(c.model,c.invalid,c.options),c.invalidExpected);
});
test('isolated checker fixtures cover every required rule',()=>{
  assert.deepEqual(ruleCases.map(c=>c.name).sort(),[
    'teacher-real-overlap','class-hole-and-duplicate','row-hours','block-different-days','block-slot-count',
    'same-grade-block-overlap','section-subject-overlap','coupled-section-overlap','block-forbidden-cell','lead-friday-first',
    'grade-three-career','first-period-day-count','last-period-day-count','daily-hours-lower','daily-hours-upper',
    'four-consecutive','lunch-two-fourth-periods','art-two-plus-one','dependent-subject','instructor-days',
    'two-per-day-separation','subject-once-per-day','score-recalculation',
  ].sort());
});
test('coupled sections use each subject’s total hours within a grade, block and division',()=>{
  const row={grade:'2',block:'2A',div:'2A1',blockLen:3,subject:'선택',teacher:'가상강사',hours:2};
  const career={...row,subject:'가상진로',teacher:'가상강사2',hours:1};
  const split={...career,subject:row.subject};
  const full={...row,subject:'가상병렬',teacher:'가상강사3',hours:3};
  for(const [rows,expected] of [
    [[row,career],[[0,1]]],
    [[row,split],[]],
    [[row,{...career,hours:2}],[]],
    [[row],[]],
    [[full],[]],
    [[row,career,full],[[0,1]]],
    [[{...row,hours:1},career,split],[[0,2,1]]],
    ...[['grade','3'],['block','2B'],['div','2A2']].map(([key,value])=>[[row,{...career,[key]:value}],[]]),
  ])assert.deepEqual(coupledSectionGroups(rows),expected);
});
test('WASM rejects a forced coupled overlap with every policy rule off',async()=>{
  const {model,options}=await json(new URL('coupled-sections/input.json',root));
  const rules=Object.fromEntries(POLICY_RULES.map(({id})=>[id,false]));
  const v=validateModel(model,{...options,rules});
  assert.deepEqual(v.errors,[]);
  const b=buildStage(v.model,v.options,api,{stage:'1'});
  for(const i of [0,1])b.cm.add(b.y.get(JSON.stringify([i,0])).eq(1));
  const bytes=await api.CpSat.createModel(b.cm.modelProto);
  const {response}=await api.CpSat.solveProto(bytes,{numWorkers:1,maxTimeInSeconds:10});
  assert([3,'INFEASIBLE'].includes(response.status));
});
test('only the switched-off checker rules accept their isolated violations',()=>{
  const switches={
    'block-forbidden-cell':'blockTimeBan','lead-friday-first':'leadFridayFirst',
    'grade-three-career':'careerFridayFirst','first-period-day-count':'firstLastDays',
    'last-period-day-count':'firstLastDays','daily-hours-lower':'dailyMin','daily-hours-upper':'dailyMax',
    'four-consecutive':'maxRun3','lunch-two-fourth-periods':'lunchBreak','art-two-plus-one':'artSplit',
    'dependent-subject':'dependents','two-per-day-separation':'subjectOncePerDay','subject-once-per-day':'subjectOncePerDay',
  };
  for(const c of ruleCases){
    const id=switches[c.name];
    assert.deepEqual(checkTimetable(c.model,c.invalid,{...c.options,rules:id?{[id]:false}:{dailyMin:false}}),
      id?{...c.invalidExpected,ok:true,status:'검증 통과',errors:[]}:c.invalidExpected,c.name);
  }
  for(const [name,id] of [['daily-hours-lower','dailyMax'],['daily-hours-upper','dailyMin']]){
    const c=ruleCases.find(c=>c.name===name);
    assert.deepEqual(checkTimetable(c.model,c.invalid,{...c.options,rules:{[id]:false}}),c.invalidExpected,name);
  }
});
test('WASM honors rule switches through each stage and retains negative first/last penalties',async()=>{
  const {model,options}=await json(new URL('rules-off/input.json',root));
  const result=await solveTimetable(model,{...options,startLimit:5,weights:{over4:0,lunch:0,run3:0,firstlast:10}},api,
    {limits:[10,5,5],workers:1});
  assert.equal(result.status,'SUCCESS');
  assert.equal(result.adoptedStage,'2.5');
  assert.equal(result.checker.ok,true);
  assert.equal(result.options.rules.dailyMin,false);
  assert(result.scores.가상교사<0);
  assert.deepEqual(result.options.blockTimeBan,options.blockTimeBan);
  assert.deepEqual(result.options.dependents,options.dependents);
  const art=result.BAN_PLACE.filter(r=>r.sub==='미술');
  assert.equal(new Set(art.map(r=>r.d)).size,3);
  const invalid=structuredClone(result),first=invalid.BAN_PLACE.find(r=>r.sub==='미술');
  const other=invalid.BAN_PLACE.find(r=>r.d===first.d&&r.sub!=='미술');
  const second=invalid.BAN_PLACE.find(r=>r.sub==='미술'&&r.d!==first.d);
  [[other.d,other.p],[second.d,second.p]]=[[second.d,second.p],[other.d,other.p]];
  const v=validateModel(model,result.options);
  invalid.scores=checkTimetable(v.model,invalid,result.options).scores;
  assert.deepEqual(checkTimetable(v.model,invalid,result.options).errors,['하루 과목 횟수']);
  assert.equal(checkTimetable(v.model,invalid,{...result.options,rules:{...result.options.rules,subjectOncePerDay:false}}).ok,true);
});
test('joined lunch periods count as consecutive in the model and independent checker',async()=>{
  const {model,options}=await json(new URL('lunch-joined/input.json',root));
  const [{result}]=await json(new URL('lunch-joined/checker.json',root));
  const v=validateModel(model,options),rules={...v.options.rules,maxRun3:true};
  assert.deepEqual(result.scores,{constructor:4,toString:0});
  assert.deepEqual(checkTimetable(v.model,result,{...options,rules}).errors,['최대 3연강']);
  assert.deepEqual(checkTimetable(v.model,{...result,scores:{constructor:2,toString:0}},
    {...options,rules:{...rules,lunchBreak:true}}).errors,['점심 보장']);
  const inheritedScores=Object.assign(Object.create({toString:0}),{constructor:4,other:0});
  assert.deepEqual(checkTimetable(v.model,{...result,scores:inheritedScores},options).errors,['불편 점수 재계산 불일치']);

  for(const maxRun3 of [true,false]){
    const b=buildStage(v.model,{...v.options,rules:{...rules,maxRun3}},api,{stage:'2',bestPlaced:31});
    b.banUnit.get(1).units.forEach((u,i)=>b.cm.add(u.cells.get(JSON.stringify([0,i+2])).eq(1)));
    const bytes=await api.CpSat.createModel(b.cm.modelProto);
    const {response}=await api.CpSat.solveProto(bytes,{numWorkers:1,maxTimeInSeconds:10});
    if(maxRun3)assert([3,'INFEASIBLE'].includes(response.status));
    else{
      assert([4,'OPTIMAL'].includes(response.status));
      for(const [teacher,score] of b.pen)assert.equal(Number(response.solution[score.index]),result.scores[teacher]);
      assert.equal(scoreBounds(options.weights,4)[1],16);
    }
  }
});
test('rule IDs match Python and validation applies defaults and ignores retired IDs',async()=>{
  const source=await readFile(new URL('../../../timetable-solver/tt_solver/validation.py',import.meta.url),'utf8');
  const declaration=source.match(/^POLICY_RULE_IDS = \(([\s\S]*?)^\)/m)[1];
  const ids=POLICY_RULES.map(rule=>rule.id);
  assert.deepEqual(ids,[...declaration.matchAll(/'([^']+)'/g)].map(match=>match[1]));
  const {model}=await json(new URL('small/input.json',root));
  for(const rules of [null,[],true,'dailyMin',{dailyMin:0},{dailyMin:'false'},{dailyMin:null}]){
    assert(validateModel(model,{rules}).errors.some(error=>error.startsWith('rules')));
    assert(validateModel({...model,options:{rules}}).errors.some(error=>error.startsWith('rules')));
  }
  const v=validateModel({...model,options:{rules:{dailyMin:false,retired:'ignored'}}});
  assert.deepEqual(v.errors,[]);
  assert.deepEqual(v.options.rules,Object.fromEntries(ids.map(id=>[id,id!=='dailyMin'])));
  assert.equal(validateModel(model).options.rules,undefined);
});
test('WASM solve, warm start, skipped stage zero, progress and cancellation',async()=>{
  const input=await json(new URL('small/input.json',root)),events=[];
  const result=await solveTimetable(input.model,{},api,{limits:[10,0,0],workers:1,onProgress:e=>events.push(e)});
  assert.equal(result.status,'SUCCESS');assert.equal(result.checker.ok,true);assert.equal(result.stages[0].reason,'zero_limit');assert.equal(result.stages[1].status,'OPTIMAL');
  assert.equal(Object.hasOwn(result.options,'rules'),false);
  for(const key of ['calendar','leadExclusion','firstLastDays','dailyMin','dailyMax','splitSubjects','fixedPlacements','teacherAvailability'])assert.equal(Object.hasOwn(result.options,key),false);
  assert.ok(events.some(e=>e.type==='stage-start'));assert.ok(events.some(e=>e.type==='stage-end'));assert.ok(events.some(e=>e.type==='solution'));
  const again=await solveTimetable(input.model,{startLimit:10,rules:{dailyMin:true}},api,{limits:[10,1,1],workers:1,warmStart:result});
  assert.equal(again.status,'SUCCESS');assert.equal(again.warmStart.matchRate,1);assert.equal(again.stages[0].reason,'previous_result');
  assert.equal(Object.hasOwn(again.options,'rules'),false);
  const abort=new AbortController();abort.abort();assert.equal((await solveTimetable(input.model,{},api,{signal:abort.signal})).status,'CANCELLED');
  const live=new AbortController();const cancelled=await solveTimetable(input.model,{},api,{signal:live.signal,workers:1,limits:[10,0,0],onProgress:e=>{if(e.type==='stage-start')live.abort();}});assert.equal(cancelled.status,'CANCELLED');
});
test('daily load counts days with at least five actual lessons, including moving lessons',async()=>{
  const teacher='가상교사';
  for(const [days,hours,over4,expected] of [[1,4,1,0],[1,5,1,1],[2,6,3,6],[3,5,1,4],[4,5,1,8],[5,5,1,16],[5,5,0,0],[5,5,-2,-32]]){
    const calendar=Array.from({length:days},(_,d)=>[1,2,3,5,6,7].slice(0,hours).map(p=>[d,p])).flat();
    const raw={...params.model,teachers:[teacher],buja:[],gangsa:[],classes:{1:1},
      blocks:[{grade:'1',teacher,subject:'이동',block:'1A',div:'1A1',blockLen:1,hours:1}],
      bans:[{grade:'1',teacher,subject:'반수업',cls:'1',hours:calendar.length-1}]};
    const weights={over4,firstlast:0,lunch:0,run3:0};
    const options={calendar,weights,rules:{firstLastDays:false,dailyMax:false,subjectOncePerDay:false}};
    const result=await solveTimetable(raw,options,api,{limits:[5,5,5],workers:1});
    assert.equal(result.adoptedStage,'2.5');
    assert.deepEqual(result.scores,{[teacher]:expected});
    assert.deepEqual(result.checker,{ok:true,status:'검증 통과',errors:[],scores:result.scores});
    const [lo,hi]=scoreBounds(weights,calendar.length,options);
    assert.ok(lo<=expected&&expected<=hi);
  }
});
test('regular-teacher WASM scores and relaxed stage',async()=>{
  const input=await json(new URL('normal-pair/input.json',root)),prior=(await json(new URL('normal-pair/checker.json',root)))[0].result;
  const r=await solveTimetable(input.model,input.options,api,{limits:[10,5,1],warmStart:prior,workers:1});assert.equal(r.status,'SUCCESS');assert.equal(r.checker.ok,true);assert.ok(Object.keys(r.scores).length);
  const {model}=await json(new URL('small/input.json',root));const relaxed=await solveTimetable(model,{startLimit:5},api,{limits:[5,0,0],workers:1});assert.equal(relaxed.stages[0].status,'OPTIMAL');assert.equal(relaxed.stages[0].adopted,false);assert.equal(relaxed.warmStart.source,'relaxed_daily_min');assert.equal(relaxed.checker.ok,true);
});
test('status distinctions and strict solution preservation',async()=>{
  const {model}=await json(new URL('small/input.json',root));
  const invalid=await solveTimetable({...model,_version:2},{},api);assert.equal(invalid.status,'VALIDATION_ERROR');
  const impossible=await solveTimetable(model,{gangsaDayCount:{가상강사:1}},api,{limits:[5,0,0],workers:1});assert.equal(impossible.status,'INFEASIBLE');
  const unknown=await solveTimetable(model,{},api,{limits:[0,0,0],workers:1});assert.equal(unknown.status,'UNKNOWN');
  for(const status of [0,1,3]){
    let calls=0;const fake={...api,CpSat:{...api.CpSat,solveProto:async(bytes,options)=>++calls===1?api.CpSat.solveProto(bytes,options):{response:{status,wallTime:0}}}};
    const result=await solveTimetable(model,{},fake,{limits:[5,1,1],workers:1});assert.equal(result.status,'SUCCESS');assert.equal(result.adoptedStage,'1');assert.equal(result.stages[2].status,['UNKNOWN','MODEL_INVALID',null,'INFEASIBLE'][status]);
  }
  const fake={...api,CpSat:{...api.CpSat,solveProto:async()=>({response:{status:1}})}};assert.equal((await solveTimetable(model,{},fake,{limits:[5,0,0]})).status,'MODEL_INVALID');
  assert.deepEqual(scoreBounds({over4:-2,lunch:3,run3:2,firstlast:4},12),[-128,128]);
});
test('input boundary rejects malformed IDs, roles, options and zero-class placements',async()=>{
  const {model}=await json(new URL('small/input.json',root));
  for(const mutate of [m=>{m.blocks[0].rowId=null;},m=>{m.options=null;},m=>{m.flags=null;},m=>{m.classes={'2':0};},m=>{m.gangsa=['unknown'];}]){
    const m=structuredClone(model);mutate(m);assert.ok(validateModel(m).errors.length);
  }
  assert.ok(validateModel(model,{weights:{run3:1.5}}).errors.length);
  assert.ok(validateModel(model,{},[NaN,0,0]).errors.length);
});
