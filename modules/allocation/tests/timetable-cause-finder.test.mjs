import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findTimetableCauses} from '../shared/timetable-cause-finder.js';
import {DEFAULT_OPTIONS} from '../shared/timetable-cpsat.js';
import {diagnoseModel} from '../shared/timetable-diagnosis.js';
import {DEFAULT_CALENDAR,POLICY_RULES} from '../shared/timetable-rules.js';

const teachers=['가상교사 A','가상교사 B','가상교사 C','가상교사 D'];
const model={
  teachers,buja:[],gangsa:[],blocks:[],
  bans:teachers.map((teacher,i)=>({grade:'1',cls:String(i+1),teacher,subject:'가상미술 '+i,hours:3,art:true}))
};
const options=(enabled,overrides={})=>({
  ...DEFAULT_OPTIONS,rules:Object.fromEntries(POLICY_RULES.map(({id})=>[id,enabled.includes(id)])),...overrides
});
const status=conflict=>conflict?'INFEASIBLE':'FEASIBLE';

test('non-overlap removes only the diagnosed group and keeps its scope in the advice',async()=>{
  const first={scope:'grade',subjects:['가상미술 0','가상미술 1']};
  const second={scope:'school',subjects:['가상미술 2','가상미술 3']};
  const original=options(['subjectNonOverlap'],{nonOverlapGroups:[first,second]});
  const probes=[];
  const report=await findTimetableCauses(model,original,{
    warnings:[{rule:'subjectNonOverlap',item:1}],
    solve:async(_,probe)=>{
      if(probe.rules.subjectNonOverlap)probes.push(probe.nonOverlapGroups);
      return 'FEASIBLE';
    }
  });
  assert.deepEqual(probes,[[first]]);
  assert.deepEqual(report.causes[0].groups,[['전 학년 · 가상미술 2, 가상미술 3']]);
  assert.deepEqual(original.nonOverlapGroups,[first,second]);
});

test('checks required rules first and stops on a proved base conflict',async()=>{
  const progress=[];
  const report=await findTimetableCauses(model,options(['dailyMin'],{startLimit:15}),{
    solve:(_,probe)=>{
      assert.ok(Object.values(probe.rules).every(enabled=>!enabled));
      assert.equal(probe.startLimit,0);
      return 'INFEASIBLE';
    },
    onProgress:info=>progress.push(info)
  });
  assert.deepEqual(report,{kind:'required',causes:[],checks:1,unknown:0,timeouts:0});
  assert.deepEqual(progress,[{check:1,target:'필수 규칙'}]);
});

test('an infeasible rule with no effective items proves the required conflict after a timeout',async()=>{
  const report=await findTimetableCauses(model,options(['blockTimeBan'],{blockTimeBan:{'2A':[]}}),{
    solve:(_,probe)=>probe.rules.blockTimeBan?'INFEASIBLE':'UNKNOWN'
  });
  assert.deepEqual(report,{kind:'required',causes:[],checks:2,unknown:1,timeouts:1});
});

test('an infeasible check with all targets removed proves the required conflict after a timeout',async()=>{
  const report=await findTimetableCauses(model,options(['dailyMin']),{
    solve:(_,probe)=>probe.rules.dailyMin?'INFEASIBLE':'UNKNOWN'
  });
  assert.deepEqual(report,{kind:'required',causes:[],checks:4,unknown:1,timeouts:1});
});

test('finds multiple independent rules and their minimal teacher, subject and row sets',async()=>{
  const art=model.bans.map(row=>row.subject);
  const fixedPlacements=art.map(subject=>({grade:'1',subject,cells:[[0,2]]}));
  const original=options(['dailyMin','artSplit','careerFridayFirst'],{fixedPlacements});
  const before=structuredClone(original);
  let checks=0;
  const report=await findTimetableCauses(model,original,{
    solve:(input,probe,{searchOnly})=>{
      assert.equal(input,model);
      assert.deepEqual(searchOnly,{splitExempt:art});
      assert.ok(!Object.hasOwn(probe,'searchOnly'));
      checks++;
      const {dailyMin,artSplit,careerFridayFirst}=probe.rules;
      if(dailyMin)return status(!probe.gangsa.includes(teachers[0])&&!probe.gangsa.includes(teachers[3]));
      if(artSplit)return status(probe.splitSubjects.includes(art[1]));
      if(careerFridayFirst)return status(probe.fixedPlacements.some(row=>row.subject===art[2]));
      return 'OPTIMAL';
    }
  });
  assert.equal(report.kind,'single');
  assert.deepEqual(report.causes.map(({rule,groups,complete})=>[rule,groups,complete]),[
    ['dailyMin',[[teachers[0],teachers[3]]],true],
    ['artSplit',[[art[1]]],true],
    ['careerFridayFirst',[['1학년 '+art[2]+' · 월2교시']],true]
  ]);
  assert.equal(report.checks,checks);
  assert.equal(report.unknown,0);
  assert.deepEqual(original,before);
});

test('finds a minimal combination by deletion when no rule conflicts alone',async()=>{
  const report=await findTimetableCauses(model,options(['dailyMax','lunchBreak','maxRun3']),{
    solve:(_,probe)=>status(probe.rules.dailyMax&&probe.rules.maxRun3)
  });
  assert.equal(report.kind,'combination');
  assert.deepEqual(report.causes.map(c=>c.rule),['dailyMax','maxRun3']);
  assert.equal(report.checks,7);
});

for(const rule of ['gangsaDayCount','dailyMax']){
  test(`diagnosed teacher day hours and ${rule} are reported as a combination`,async()=>{
    const [teacher,filler]=teachers;
    const calendar=[[0,2],[0,3],[1,2],[1,3]];
    const instructor=rule==='gangsaDayCount',hours=2;
    const teacherTotal={[teacher]:hours,[filler]:calendar.length-hours};
    const input={...model,teachers:[teacher,filler],gangsa:instructor?[teacher,filler]:[filler],teacherTotal,
      bans:Object.entries(teacherTotal).map(([teacher,hours])=>({...model.bans[0],teacher,hours,art:false}))};
    const settings=options(instructor?['teacherAvailability']:['teacherAvailability','dailyMax'],{
      calendar,teacherAvailability:{[teacher]:calendar},
      teacherDayHours:{[teacher]:[1,instructor?1:null,null,null,null]},
      ...(instructor?{gangsaDayCount:{[teacher]:1}}:{dailyMax:[0,2,0,0,0]})
    });
    const warnings=diagnoseModel(input,settings);
    assert.deepEqual(warnings.map(({rule,item})=>[rule,item]),[[rule,teacher]]);
    const report=await findTimetableCauses(input,settings,{
      warnings,
      solve:(_,probe)=>{
        const limitEnabled=instructor?probe.gangsaDayCount[teacher]===1:probe.rules.dailyMax;
        return status(limitEnabled&&Object.hasOwn(probe.teacherDayHours,teacher));
      }
    });
    assert.equal(report.kind,'combination');
    assert.deepEqual(new Set(report.causes.map(c=>c.rule)),new Set(['teacherAvailability',rule]));
  });
}

test('keeps constraints after UNKNOWN and VALIDATION_ERROR in combination and item checks',async()=>{
  const original=options(['dailyMax','lunchBreak','maxRun3']);
  const combination=await findTimetableCauses(model,original,{
    solve:(_,probe)=>{
      const {dailyMax,lunchBreak,maxRun3}=probe.rules;
      if(!dailyMax&&lunchBreak&&maxRun3)return 'UNKNOWN';
      if(dailyMax&&!lunchBreak&&!maxRun3)return 'VALIDATION_ERROR';
      return status(dailyMax&&maxRun3);
    }
  });
  assert.equal(combination.kind,'combination');
  assert.deepEqual(combination.causes.map(c=>c.rule),['dailyMax','maxRun3']);
  assert.deepEqual([combination.unknown,combination.timeouts],[3,1]);
  const items=await findTimetableCauses(model,options(['dailyMin']),{
    solve:(_,probe)=>{
      if(!probe.rules.dailyMin)return 'FEASIBLE';
      if(probe.gangsa.includes(teachers[0]))return 'UNKNOWN';
      if(probe.gangsa.includes(teachers[1]))return 'VALIDATION_ERROR';
      return 'INFEASIBLE';
    }
  });
  assert.deepEqual(items.causes[0].groups,[teachers.slice(0,2)]);
  assert.equal(items.causes[0].complete,false);
  assert.equal(items.unknown,4);
  assert.equal(items.timeouts,3);
});

test('finds four independent singleton conflicts and confirms the remainder is feasible',async()=>{
  const report=await findTimetableCauses(model,options(['dailyMin']),{
    solve:(_,probe)=>status(probe.rules.dailyMin&&teachers.some(t=>!probe.gangsa.includes(t)))
  });
  const [cause]=report.causes;
  assert.equal(cause.complete,true);
  assert.equal(cause.groups.length,4);
  assert.deepEqual(cause.groups.flat().sort(),teachers);
});

test('excludes found groups from later rounds and restores temporary exclusions',async()=>{
  const conflicts=[teachers.slice(0,2),teachers.slice(1,3),teachers.slice(2)];
  const report=await findTimetableCauses(model,options(['dailyMin']),{
    solve:(_,probe)=>status(probe.rules.dailyMin&&conflicts.some(group=>group.every(t=>!probe.gangsa.includes(t))))
  });
  assert.deepEqual(report.causes[0].groups,[conflicts[2],conflicts[0]]);
  assert.equal(report.causes[0].complete,true);
});

test('starts with all diagnosed teachers, then searches the remaining teachers',async()=>{
  const extra='가상교사 E';
  const input={...model,teachers:[...teachers,extra],bans:[...model.bans,{...model.bans[0],teacher:extra,hours:10}],
    teacherTotal:Object.fromEntries([...teachers.map(t=>[t,3]),[extra,10]])};
  const settings=options(['dailyMin']);
  const warnings=diagnoseModel(input,settings);
  assert.deepEqual(warnings.map(({rule,item})=>[rule,item]),teachers.map(t=>['dailyMin',t]));
  const report=await findTimetableCauses(input,settings,{
    warnings:[...warnings,warnings[0],{rule:'dailyMax',item:extra},{rule:'dailyMin',item:'없는 교사'}],
    solve:(_,probe)=>{
      if(!probe.rules.dailyMin)return 'FEASIBLE';
      assert.ok(teachers.every(t=>probe.gangsa.includes(t)));
      return status(!probe.gangsa.includes(extra));
    }
  });
  assert.deepEqual(report.causes[0].groups,[...teachers.map(t=>[t]),[extra]]);
  assert.equal(report.causes[0].complete,true);
});

test('maps a class warning to the exact fixed placement row and a subject warning to its teacher',async()=>{
  const teacher=teachers[0],subject='가상미술';
  const input={...model,teachers:[teacher],bans:[{...model.bans[0],subject,art:false}],teacherTotal:{[teacher]:3}};
  const fixedPlacements=[
    {grade:'1',subject,cells:[[0,2],[0,3],[1,2]]},
    {grade:'1',subject,cells:[[0,2]]}
  ];
  const settings=options(['careerFridayFirst','subjectOncePerDay'],{fixedPlacements,calendar:[[0,2],[0,3],[1,2]]});
  const warnings=diagnoseModel(input,settings);
  assert.deepEqual(warnings.map(({rule,item})=>[rule,item]),[['subjectOncePerDay',teacher],['careerFridayFirst',1]]);
  const report=await findTimetableCauses(input,settings,{
    warnings,
    solve:(_,probe)=>{
      if(probe.rules.subjectOncePerDay)assert.deepEqual(probe.gangsa,[teacher]);
      if(probe.rules.careerFridayFirst)assert.deepEqual(probe.fixedPlacements,fixedPlacements.slice(0,1));
      return 'FEASIBLE';
    }
  });
  assert.deepEqual(report.causes.map(({groups,complete})=>[groups,complete]),[
    [[[teacher]],true],
    [[['1학년 '+subject+' · 월2교시']],true]
  ]);
  assert.equal(report.checks,3);
});

test('stops after five searched rounds and marks the result incomplete',async()=>{
  const names=[...teachers,'가상교사 E','가상교사 F'];
  const input={...model,teachers:names,bans:names.map((teacher,i)=>({...model.bans[0],cls:String(i+1),teacher}))};
  const progress=[];
  const report=await findTimetableCauses(input,options(['dailyMin']),{
    solve:(_,probe)=>status(probe.rules.dailyMin&&names.some(t=>!probe.gangsa.includes(t))),
    onProgress:info=>progress.push(info.target)
  });
  assert.equal(report.causes[0].groups.length,5);
  assert.equal(new Set(report.causes[0].groups.flat()).size,5);
  assert.equal(report.causes[0].complete,false);
  assert.equal(progress.filter(target=>target.endsWith('나머지 항목')).length,4);
});

test('stops at an inconclusive remainder check while retaining diagnosis groups',async()=>{
  const report=await findTimetableCauses(model,options(['dailyMin']),{
    warnings:[{rule:'dailyMin',item:teachers[0]}],
    solve:(_,probe)=>probe.rules.dailyMin?'UNKNOWN':'FEASIBLE'
  });
  assert.deepEqual(report.causes[0].groups,[[teachers[0]]]);
  assert.equal(report.causes[0].complete,false);
  assert.deepEqual([report.checks,report.unknown,report.timeouts],[2,1,1]);
});

test('expands availability to preserve exemptions and excludes individual instructor caps',async()=>{
  const teacherAvailability={[teachers[0]]:[[0,2]],[teachers[1]]:[[1,2]]};
  const gangsaDayCount={[teachers[2]]:1,[teachers[3]]:2};
  const original=options(['dailyMin','teacherAvailability'],{teacherAvailability,gangsaDayCount,gangsa:teachers.slice(2)});
  const report=await findTimetableCauses(model,original,{
    solve:(_,probe)=>{
      assert.equal(probe.rules.teacherAvailability,true);
      assert.deepEqual(Object.keys(probe.teacherAvailability),teachers.slice(0,2));
      assert.deepEqual(probe.gangsa,teachers.slice(2));
      if(probe.rules.dailyMin)assert.ok(Object.values(probe.teacherAvailability).every(cells=>cells===DEFAULT_CALENDAR));
      return status(probe.teacherAvailability[teachers[0]].length===1||Object.hasOwn(probe.gangsaDayCount,teachers[3]));
    }
  });
  assert.equal(report.kind,'single');
  assert.deepEqual(report.causes.map(({rule,groups})=>[rule,groups]),[
    ['teacherAvailability',[[teachers[0]]]],['gangsaDayCount',[[teachers[3]]]]
  ]);
});

test('full availability still requires lessons until the rule or individual teacher is relaxed',async()=>{
  const [first,second]=teachers,calendar=[[0,2],[1,2]];
  const original=options(['teacherAvailability'],{calendar,teacherAvailability:{[first]:calendar,[second]:calendar}});
  let retained=false;
  const report=await findTimetableCauses(model,original,{
    solve:(_,probe,{searchOnly})=>{
      assert.ok(!Object.hasOwn(probe,'availabilityExempt'));
      const exempt=searchOnly.availabilityExempt??[];
      if(exempt.includes(first)&&!exempt.includes(second))retained=true;
      return status(!exempt.includes(first));
    }
  });
  assert.ok(retained);
  assert.deepEqual(report.causes.map(c=>c.groups),[[[first]]]);
});

test('relaxes exact day hours even when availability already includes every cell',async()=>{
  const [first,second]=teachers;
  const calendar=[[0,2],[1,2]];
  const teacherDayHours={[first]:[1,null,null,null,null],[second]:[null,1,null,null,null]};
  const teacherAvailability={[first]:calendar,[second]:calendar};
  for(const active of [true,false]){
    const original=options(active?['teacherAvailability']:[],{calendar,teacherAvailability,teacherDayHours});
    let sawRequired=false,sawOtherRetained=false;
    const report=await findTimetableCauses(model,original,{
      solve:(_,probe)=>{
        if(!Object.keys(probe.teacherDayHours).length)sawRequired=true;
        if(!Object.hasOwn(probe.teacherDayHours,first)&&Object.hasOwn(probe.teacherDayHours,second)){
          sawOtherRetained=true;
          assert.deepEqual(probe.teacherAvailability,teacherAvailability);
        }
        return status(Object.hasOwn(probe.teacherDayHours,first));
      }
    });
    assert(sawRequired);
    assert.equal(sawOtherRetained,active);
    if(active)assert.deepEqual(report.causes[0].groups,[[first]]);
    else assert.deepEqual(report.causes,[]);
  }
});

test('removes lead teachers, dependent rows and individual block bans',async()=>{
  const dependents=model.bans.map(({subject})=>({subject,follows:['가상선택']}));
  const original=options(['leadFridayFirst','dependents','blockTimeBan'],{
    buja:teachers,dependents,blockTimeBan:{'2A':[[0,2]],'2B':[[0,3]]}
  });
  const report=await findTimetableCauses(model,original,{
    solve:(_,probe)=>status(
      probe.rules.leadFridayFirst&&probe.buja.includes(teachers[1])||
      probe.rules.dependents&&probe.dependents.some(row=>row.subject===dependents[2].subject)||
      probe.rules.blockTimeBan&&Object.hasOwn(probe.blockTimeBan,'2B')
    )
  });
  assert.deepEqual(report.causes.map(({rule,groups})=>[rule,groups]),[
    ['leadFridayFirst',[[teachers[1]]]],['dependents',[[dependents[2].subject+' ← 가상선택']]],['blockTimeBan',[['2B · 월3교시']]]
  ]);
});

test('splits rows for the same block and retains shared cells until the last row is excluded',async()=>{
  const blockBanRows=[
    {block:'2A',cells:[[0,2],[1,2]]},
    {block:'2A',cells:[[1,2],[2,3]]},
    {block:'2B',cells:[[0,3]]}
  ];
  const original=options(['blockTimeBan'],{blockTimeBan:{'2A':[[0,2],[1,2],[2,3]],'2B':[[0,3]]}});
  let sawRemainingRow=false;
  const report=await findTimetableCauses(model,original,{
    blockBanRows,
    solve:(_,probe)=>{
      const cells=probe.blockTimeBan['2A']??[];
      const hasCause=cells.some(([d,p])=>d===2&&p===3);
      if(probe.rules.blockTimeBan&&hasCause&&cells.length===2){
        assert.deepEqual(cells,[[1,2],[2,3]]);
        sawRemainingRow=true;
      }
      return status(probe.rules.blockTimeBan&&hasCause);
    }
  });
  assert.equal(sawRemainingRow,true);
  assert.deepEqual(report.causes[0].groups,[['2A · 화2교시, 수3교시']]);
});

test('checks cancellation before the next solve and rejects an interrupted result',async()=>{
  const controller=new AbortController(),progress=[];
  let checks=0;
  await assert.rejects(findTimetableCauses(model,options(['dailyMin']),{
    signal:controller.signal,
    onProgress:info=>progress.push(info),
    solve:async(_,probe,{signal})=>{
      assert.equal(signal,controller.signal);
      checks++;
      controller.abort();
      return 'INFEASIBLE';
    }
  }),{name:'AbortError'});
  assert.equal(checks,1);
  assert.equal(progress.length,1);
});
