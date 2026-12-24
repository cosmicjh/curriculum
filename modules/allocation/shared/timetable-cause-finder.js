import {DAYS,DEFAULT_CALENDAR,POLICY_RULES,parameterDefaults} from './timetable-rules.js';

const instructorDays={id:'gangsaDayCount',name:'강사 출근 일수'};
const MAX_ROUNDS=5;
const workRules=new Set(['firstLastDays','dailyMin','dailyMax','lunchBreak','maxRun3','subjectOncePerDay']);
const cellsLabel=cells=>cells.map(([d,p])=>DAYS[d]+p+'교시').join(', ');
const omitKeys=(record,skip)=>Object.fromEntries(Object.entries(record).filter(([key])=>!skip.includes(key)));
const omitRows=(rows,skip)=>rows.filter((_,index)=>!skip.includes(index));
const identified=values=>[...new Set(values)].map(id=>({id,label:id}));

export function mergeBlockBanRows(rows){
  const blocks=new Map();
  for(const {block,cells} of rows){
    if(!blocks.has(block))blocks.set(block,new Map());
    for(const cell of cells)blocks.get(block).set(cell.join(','),cell);
  }
  return Object.fromEntries([...blocks].map(([block,cells])=>[block,[...cells.values()]]));
}

function ruleItems(rule,model,options,splitExempt,blockBanRows){
  if(workRules.has(rule)){
    const rows=rule==='subjectOncePerDay'?model.bans.filter(r=>!splitExempt.includes(r.subject)):[...model.bans,...model.blocks];
    const teachers=rule==='firstLastDays'?model.teachers:rows.map(r=>r.teacher);
    const restricted=rule==='firstLastDays'||rule==='dailyMin';
    return identified(teachers.filter(t=>!options.gangsa.includes(t)&&(!restricted||!Object.hasOwn(options.teacherAvailability,t))));
  }
  switch(rule){
    case 'leadFridayFirst': return identified(options.buja);
    case 'artSplit': return identified(options.splitSubjects);
    case 'careerFridayFirst': return options.fixedPlacements.map(({grade,subject,cells},id)=>({id,label:grade+'학년 '+subject+' · '+cellsLabel(cells)}));
    case 'dependents': return options.dependents.map(({subject,follows},id)=>({id,label:subject+' ← '+follows.join(', ')}));
    case 'subjectNonOverlap': return options.nonOverlapGroups.map(({scope,subjects},id)=>({id,label:(scope==='grade'?'같은 학년':'전 학년')+' · '+subjects.join(', ')}));
    case 'blockTimeBan': return blockBanRows.map(({block,cells},id)=>({id,label:block+' · '+cellsLabel(cells)}));
    case 'teacherAvailability': return identified(Object.keys(options.teacherAvailability).filter(t=>!options.gangsa.includes(t)||options.teacherAvailability[t].length<options.calendar.length||Object.hasOwn(options.teacherDayHours,t)));
    case 'gangsaDayCount': return identified(Object.keys(options.gangsaDayCount));
  }
}

function relaxItems(rule,options,skip,blockBanRows){
  if(workRules.has(rule))return {gangsa:[...options.gangsa,...skip]};
  switch(rule){
    case 'leadFridayFirst': return {buja:options.buja.filter(t=>!skip.includes(t))};
    case 'artSplit': return {splitSubjects:options.splitSubjects.filter(s=>!skip.includes(s))};
    case 'careerFridayFirst': return {fixedPlacements:omitRows(options.fixedPlacements,skip)};
    case 'dependents': return {dependents:omitRows(options.dependents,skip)};
    case 'subjectNonOverlap': return {nonOverlapGroups:omitRows(options.nonOverlapGroups,skip)};
    case 'blockTimeBan': return {blockTimeBan:mergeBlockBanRows(omitRows(blockBanRows,skip))};
    case 'teacherAvailability': return {
      teacherAvailability:{...options.teacherAvailability,...Object.fromEntries(skip.map(t=>[t,options.calendar]))},
      teacherDayHours:omitKeys(options.teacherDayHours,skip)
    };
    case 'gangsaDayCount': return {gangsaDayCount:omitKeys(options.gangsaDayCount,skip)};
  }
}

export async function findTimetableCauses(model,options,{solve,signal,onProgress,blockBanRows,warnings=[]}){
  const calendar=options.calendar??DEFAULT_CALENDAR;
  const blockRows=(blockBanRows??Object.entries(options.blockTimeBan).map(([block,cells])=>({block,cells}))).filter(row=>row.cells.length);
  const settings={...parameterDefaults(model,calendar),...options,calendar,
    buja:options.buja??model.buja,gangsa:options.gangsa??model.gangsa,startLimit:0};
  const enabled=POLICY_RULES.filter(({id})=>settings.rules?.[id]!==false&&(id!=='subjectNonOverlap'||settings.nonOverlapGroups.length));
  if(Object.keys(settings.gangsaDayCount).length)enabled.push(instructorDays);
  const hasAvailability=enabled.some(({id})=>id==='teacherAvailability');
  const availability=hasAvailability?settings.teacherAvailability:{};
  const splitExempt=enabled.some(({id})=>id==='artSplit')?settings.splitSubjects:[];
  let checks=0,unknown=0,timeouts=0;
  const report=(kind,causes=[])=>({kind,causes,checks,unknown,timeouts});
  const describe=({id,name})=>({rule:id,name});

  async function check(rules,target,relaxed={},excludedTeachers=[]){
    signal?.throwIfAborted();
    checks++;
    onProgress?.({check:checks,target});
    signal?.throwIfAborted();
    const has=id=>rules.some(r=>r.id===id);
    const probe={
      ...settings,
      rules:Object.fromEntries(POLICY_RULES.map(({id})=>[id,id==='teacherAvailability'?hasAvailability:has(id)])),
      teacherAvailability:has('teacherAvailability')?availability:Object.fromEntries(Object.keys(availability).map(t=>[t,calendar])),
      teacherDayHours:has('teacherAvailability')?settings.teacherDayHours:{},
      gangsaDayCount:has('gangsaDayCount')?settings.gangsaDayCount:{},
      ...relaxed
    };
    const availabilityExempt=has('teacherAvailability')?excludedTeachers:Object.keys(availability);
    const searchOnly={splitExempt};
    if(availabilityExempt.length)searchOnly.availabilityExempt=availabilityExempt;
    const status=await solve(model,probe,{signal,searchOnly});
    signal?.throwIfAborted();
    if(status==='INFEASIBLE')return 'infeasible';
    if(status==='OPTIMAL'||status==='FEASIBLE')return 'feasible';
    if(status!=='UNKNOWN'&&status!=='VALIDATION_ERROR')throw Error('원인 찾기 확인 오류: '+status);
    unknown++;
    if(status==='UNKNOWN')timeouts++;
    return 'unknown';
  }

  if(await check([],'필수 규칙')==='infeasible')return report('required');
  if(!enabled.length)return report('undetermined');
  const itemSettings={...settings,teacherAvailability:availability};
  const singleRuleWarnings=warnings.filter(warning=>!warning.requiresRuleCombination);
  const alone=[];
  for(const rule of enabled){
    const items=ruleItems(rule.id,model,itemSettings,splitExempt,blockRows);
    const seeds=items.filter(({id})=>singleRuleWarnings.some(warning=>warning.rule===rule.id&&warning.item===id));
    if(!seeds.length&&await check([rule],rule.name)!=='infeasible')continue;
    if(!items.length)return report('required');
    alone.push({rule,items,seeds});
  }

  if(!alone.length){
    let remaining=enabled;
    for(const rule of enabled){
      const trial=remaining.filter(r=>r!==rule);
      if(await check(trial,rule.name+' 제외')==='infeasible')remaining=trial;
    }
    return remaining.length?report('combination',remaining.map(rule=>describe(rule))):report('required');
  }

  const causes=[];
  for(const {rule,items,seeds} of alone){
    const groups=seeds.map(({label})=>[label]);
    const excluded=new Set(seeds.map(({id})=>id));
    const probe=(skip,target)=>check([rule],rule.name+' · '+target,relaxItems(rule.id,itemSettings,[...skip],blockRows),[...skip]);
    const checkRemaining=()=>probe(excluded,'나머지 항목');
    let remainingStatus=seeds.length?await checkRemaining():'infeasible';
    for(let round=1;remainingStatus==='infeasible';round++){
      const active=items.filter(({id})=>!excluded.has(id));
      if(!active.length)return report('required');
      const skipped=new Set(excluded);
      async function remove(batch){
        if(!batch.length)return;
        const trial=new Set([...skipped,...batch.map(({id})=>id)]);
        const target=batch[0].label+(batch.length>1?' 외 '+(batch.length-1)+'건':'')+' 제외';
        if(await probe(trial,target)==='infeasible')for(const {id} of batch)skipped.add(id);
        else if(batch.length>1){
          const middle=Math.ceil(batch.length/2);
          await remove(batch.slice(0,middle));
          await remove(batch.slice(middle));
        }
      }
      const middle=Math.ceil(active.length/2);
      await remove(active.slice(0,middle));
      await remove(active.slice(middle));
      const group=active.filter(({id})=>!skipped.has(id));
      if(!group.length)return report('required');
      groups.push(group.map(({label})=>label));
      for(const {id} of group)excluded.add(id);
      if(round===MAX_ROUNDS)break;
      remainingStatus=await checkRemaining();
    }
    causes.push({...describe(rule),groups,complete:remainingStatus==='feasible'});
  }
  return report('single',causes);
}
