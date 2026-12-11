import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findTimetableCauses} from '../shared/timetable-cause-finder.js';
import {DEFAULT_OPTIONS} from '../shared/timetable-cpsat.js';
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
  assert.deepEqual(report.causes.map(({rule,items})=>[rule,items]),[
    ['dailyMin',[teachers[0],teachers[3]]],
    ['artSplit',[art[1]]],
    ['careerFridayFirst',['1학년 '+art[2]+' · 월2교시']]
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
  assert.deepEqual(items.causes[0].items,teachers.slice(0,2));
  assert.equal(items.unknown,3);
  assert.equal(items.timeouts,2);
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
  assert.deepEqual(report.causes.map(({rule,items})=>[rule,items]),[
    ['teacherAvailability',[teachers[0]]],['gangsaDayCount',[teachers[3]]]
  ]);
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
  assert.deepEqual(report.causes.map(({rule,items})=>[rule,items]),[
    ['leadFridayFirst',[teachers[1]]],['dependents',[dependents[2].subject+' ← 가상선택']],['blockTimeBan',['2B · 월3교시']]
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
  assert.deepEqual(report.causes[0].items,['2A · 화2교시, 수3교시']);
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
