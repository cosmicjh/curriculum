import test from 'node:test';
import assert from 'node:assert/strict';
import {auditCoupledCohorts,buildSections,courseSpreadSummary,pairKey,runSheet,sectionCapacities,validateResult} from '../assets/section-assignment/engine.js';

test('section capacities rise only for overcrowded courses and validation rejects excess assignments',async()=>{
 const sheet={
  name:'가상 신청',courses:{가상초과:2,가상유지:1},courseCredits:{가상초과:3,가상유지:3},
  groups:['A','B'],groupCredits:[3,3],students:Array.from({length:7},(_,rowIndex)=>({
   rowIndex,selected:[rowIndex<5?'가상초과':'가상유지']
  }))
 };
 sheet.algoState=buildSections(sheet);
 const opts={
  nGroups:2,maxPerSection:2,allowedDiff:1,baseSeed:42,maxIter:5,nCandidates:1,
  courseCredits:sheet.courseCredits,groupCredits:sheet.groupCredits,bigsecCourses:new Set(),
  searchProfile:{maxAttempts:2,deepCandidates:1,deepIter:5,shortlist:1}
 };
 const logs=[];
 const {topCandidates:[{result}]}=await runSheet(sheet,opts,(message,level)=>logs.push({message,level}));
 assert(result.validation.ok&&result.validation.complete);
 const {가상초과:raised,가상유지:ordinary}=sheet.algoState.courseToSections;
 const capacities=sectionCapacities(sheet,2);
 assert.deepEqual(raised.map(sid=>capacities[sid]),[3,3]);
 assert.deepEqual(ordinary.map(sid=>capacities[sid]),[2]);
 assert.deepEqual(raised.map(sid=>result.sectionLoad[sid]).sort(),[2,3]);
 assert.equal(result.sectionLoad[ordinary[0]],2);
 assert.equal(logs.filter(({level})=>level==='warn').length,1);
 assert.match(logs.find(({level})=>level==='warn').message,/가상초과.*신청 5명.*2분반.*적용 정원 3명/);
 const target=raised.find(sid=>result.sectionLoad[sid]===3),source=raised.find(sid=>sid!==target);
 const row=sheet.students.find(s=>result.assignments[s.rowIndex][0]===source);
 result.assignments[row.rowIndex][0]=target;
 result.sectionLoad[source]--;result.sectionLoad[target]++;
 assert.deepEqual(validateResult(sheet,result,opts).errors,[`분반 ${target}: 정원 초과`]);
});

async function coupledAssignment(light,bigSection=false){
 const groups=bigSection?['A']:['A','B'];
 const sheet={
  name:'가상 배정',courses:{가상집중:1,가상소수:1,가상공통:2},courseCredits:{가상집중:2,가상소수:2,가상공통:1},
  groups,groupCredits:groups.map(()=>3),
  students:Array.from({length:8+light},(_,rowIndex)=>({rowIndex,selected:[rowIndex<8?'가상집중':'가상소수','가상공통']}))
 };
 sheet.algoState=buildSections(sheet);
 const opts={
  nGroups:groups.length,maxPerSection:5,allowedDiff:1,baseSeed:42,maxIter:5,nCandidates:1,
  courseCredits:sheet.courseCredits,groupCredits:sheet.groupCredits,
  creditPairs:new Set([pairKey('가상집중','가상공통'),pairKey('가상소수','가상공통')]),
  bigsecCourses:new Set(bigSection?['가상공통']:[]),searchProfile:{maxAttempts:2,deepCandidates:1,deepIter:5,shortlist:1}
 };
 const warnings=[];
 const {topCandidates:[{result}]}=await runSheet(sheet,opts,(msg,level)=>{if(level==='warn')warnings.push(msg);});
 return {result,warnings,sheet};
}

test('a coupled section warns when its partner limits the raised capacity',async()=>{
 const {result,warnings,sheet}=await coupledAssignment(2);
 assert(result.validation.ok);
 assert.equal(result.validation.complete,false);
 assert.equal(result.unassigned.length,3);
 assert.deepEqual(result.sectionLoad,[5,2,5,2]);
 assert.deepEqual(sectionCapacities(sheet,5,result.validation.cohortLinks),[5,5,5,5]);
 assert(warnings.some(msg=>/가상집중.*신청 8명.*적용 정원 8명으로 상향/.test(msg)));
 assert(warnings.some(msg=>/2\+1 결합.*가상집중.*가상공통.*적용 정원 5명으로 제한/.test(msg)));
});

test('raised coupled capacities keep both groups intact in parallel big sections',async()=>{
 const {result,warnings}=await coupledAssignment(8,true);
 assert(result.validation.ok&&result.validation.complete);
 assert.deepEqual(result.sectionLoad,[8,8,8,8]);
 assert.deepEqual(result.secToGroup,[0,0,0,0]);
 assert.equal(result.validation.parallelPeaks.가상공통,2);
 assert.equal(result.validation.parallelLimits.가상공통,2);
 assert.equal(result.validation.cohortLinks.length,2);
 assert.equal(warnings.filter(msg=>msg.includes('적용 정원 8명으로 상향')).length,3);
 assert(!warnings.some(msg=>msg.includes('으로 제한')));
});

test('결합 인원 따르기는 2학점 정원으로 완전배정하고 초과·편차를 검증한다',async()=>{
 const populations=[['보건',149,4],['인간과 심리',77,4],['논리와 사고',25,1],['미술과 매체',32,1]];
 const groups=['A','B','C','D'];
 const students=populations.flatMap(([course,count])=>Array.from({length:count},()=>[course,'공강']))
  .map((selected,rowIndex)=>({selected,rowIndex}));
 const sheet={
  name:'가상 결합 배정',students,groups,groupCredits:groups.map(()=>3),
  courses:{...Object.fromEntries(populations.map(([course,,sections])=>[course,sections])),공강:10},
  courseCredits:{...Object.fromEntries(populations.map(([course])=>[course,2])),공강:1}
 };
 sheet.algoState=buildSections(sheet);
 const opts={
  nGroups:groups.length,maxPerSection:35,allowedDiff:0,baseSeed:42,maxIter:5,nCandidates:1,
  courseCredits:sheet.courseCredits,groupCredits:sheet.groupCredits,
  creditPairs:new Set(populations.map(([course])=>pairKey(course,'공강'))),
  bigsecCourses:new Set(['공강']),parallelLimits:{공강:3},
  searchProfile:{maxAttempts:2,deepCandidates:1,deepIter:5,shortlist:1}
 };
 async function run(coupledFollowTwoCredit){
  const logs=[];
  const {topCandidates:[{result}]}=await runSheet(sheet,{...opts,coupledFollowTwoCredit},(message,level)=>logs.push({message,level}));
  return {result,logs};
 }
 const health=sheet.algoState.courseToSections.보건;
 const off=await run(false);
 assert(off.result.validation.ok);
 assert.equal(off.result.validation.complete,false);
 assert.equal(off.result.unassigned.length,9);
 assert(health.every(sid=>off.result.sectionLoad[sid]===35));
 assert(off.logs.some(({message,level})=>level==='warn'&&/2\+1 결합.*보건.*적용 정원 35명으로 제한/.test(message)));

 const {result,logs}=await run(true);
 const followOpts={...opts,coupledFollowTwoCredit:true};
 const {links,ok}=auditCoupledCohorts(sheet,result,followOpts);
 assert(ok&&result.validation.ok&&result.validation.complete);
 assert.equal(links.length,10);
 assert(!logs.some(({message})=>message.includes('으로 제한')));
 assert(health.every(sid=>result.sectionLoad[sid]<=38));
 const capacities=sectionCapacities(sheet,35,links,true);
 for(const {course2,parentSid,childSid} of links){
  assert.equal(result.sectionLoad[childSid],result.sectionLoad[parentSid]);
  assert.equal(capacities[parentSid],course2==='보건'?38:35);
  assert.equal(capacities[childSid],capacities[parentSid]);
 }
 const spread=courseSpreadSummary(sheet,result.sectionLoad,followOpts);
 assert(!Object.hasOwn(spread.courses,'공강'));
 assert(courseSpreadSummary(sheet,result.sectionLoad).courses.공강.spread>=18);
 assert.deepEqual(result.rebalanceStats.after,spread);
 assert.equal(spread.maxSpread,1);

 const target=links.find(l=>l.course2==='보건'&&result.sectionLoad[l.parentSid]===38);
 const source=links.find(l=>l.course2==='보건'&&l!==target);
 const student=students.find(s=>result.assignments[s.rowIndex][0]===source.parentSid);
 result.assignments[student.rowIndex]=[target.parentSid,target.childSid];
 for(const sid of [target.parentSid,target.childSid])result.sectionLoad[sid]++;
 for(const sid of [source.parentSid,source.childSid])result.sectionLoad[sid]--;
 assert(auditCoupledCohorts(sheet,result,followOpts).ok);
 const checked=validateResult(sheet,result,followOpts);
 assert.equal(checked.ok,false);
 assert.deepEqual(checked.errors,[target.parentSid,target.childSid].sort((a,b)=>a-b).map(sid=>`분반 ${sid}: 정원 초과`));
});

test('결합 인원 따르기는 결합되지 않은 1학점 과목에 영향을 주지 않는다',async()=>{
 const sheet={
  name:'가상 독립 배정',courses:{가상독립:2},courseCredits:{가상독립:1},
  groups:['A','B'],groupCredits:[1,1],
  students:Array.from({length:5},(_,rowIndex)=>({rowIndex,selected:['가상독립']}))
 };
 sheet.algoState=buildSections(sheet);
 const opts={
  nGroups:2,maxPerSection:2,allowedDiff:0,baseSeed:42,maxIter:5,nCandidates:1,
  courseCredits:sheet.courseCredits,groupCredits:sheet.groupCredits,
  searchProfile:{maxAttempts:2,deepCandidates:1,deepIter:5,shortlist:1}
 };
 const off=await runSheet(sheet,opts,()=>{});
 const on=await runSheet(sheet,{...opts,coupledFollowTwoCredit:true},()=>{});
 assert.deepEqual(on,off);
 const {sectionLoad}=on.topCandidates[0].result;
 assert.equal(courseSpreadSummary(sheet,sectionLoad,{coupledFollowTwoCredit:true}).courses.가상독립.spread,1);
});

test('2+1 결합 감사는 빈 짝과 학생이 있는 짝 모두 3학점 시간블록을 요구한다',async()=>{
 const sheet={
  name:'가상 빈 결합 감사',
  students:[{rowIndex:0,selected:['가상2','가상1']}],
  courses:{가상2:2,가상1:2},courseCredits:{가상2:2,가상1:1},
  groups:['A','B','C'],groupCredits:[3,3,2]
 };
 sheet.algoState=buildSections(sheet);
 for(const coupledFollowTwoCredit of [false,true]){
  const opts={
   nGroups:3,maxPerSection:2,allowedDiff:0,baseSeed:42,maxIter:3,nCandidates:1,
   courseCredits:sheet.courseCredits,groupCredits:sheet.groupCredits,
   creditPairs:new Set([pairKey('가상2','가상1')]),coupledFollowTwoCredit,
   searchProfile:{maxAttempts:2,deepCandidates:1,deepIter:3,shortlist:1}
  };
  const {topCandidates:[{result}]}=await runSheet(sheet,opts,()=>{});
  const valid=validateResult(sheet,result,opts);
  assert(valid.ok&&valid.complete&&valid.cohortOk);
  assert.deepEqual(valid.cohortLinks.map(link=>link.count).sort(),[0,1]);
  assert(valid.cohortLinks.every(({parentSid})=>sheet.groupCredits[result.secToGroup[parentSid]]===3));

  for(const {parentSid,childSid,count} of valid.cohortLinks){
   const misplaced=structuredClone(result);
   misplaced.secToGroup[parentSid]=misplaced.secToGroup[childSid]=2;
   const checked=validateResult(sheet,misplaced,opts);
   assert.equal(checked.ok,false,`옵션 ${coupledFollowTwoCredit}, 짝 인원 ${count}명`);
   assert.equal(checked.cohortOk,false);
   assert(checked.errors.some(error=>error.includes('3학점 이상 시간블록')));
  }
 }
});
