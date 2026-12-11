import {DAYS,DEFAULT_CALENDAR,POLICY_RULES,parameterDefaults} from './timetable-rules.js';

const instructorDays={id:'gangsaDayCount',name:'강사 출근 일수'};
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
    case 'blockTimeBan': return blockBanRows.map(({block,cells},id)=>({id,label:block+' · '+cellsLabel(cells)}));
    case 'teacherAvailability': return identified(Object.keys(options.teacherAvailability).filter(t=>options.teacherAvailability[t].length<options.calendar.length));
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
    case 'blockTimeBan': return {blockTimeBan:mergeBlockBanRows(omitRows(blockBanRows,skip))};
    case 'teacherAvailability': return {
      teacherAvailability:{...options.teacherAvailability,...Object.fromEntries(skip.map(t=>[t,options.calendar]))}
    };
    case 'gangsaDayCount': return {gangsaDayCount:omitKeys(options.gangsaDayCount,skip)};
  }
}

export async function findTimetableCauses(model,options,{solve,signal,onProgress,blockBanRows}){
  const calendar=options.calendar??DEFAULT_CALENDAR;
  const blockRows=(blockBanRows??Object.entries(options.blockTimeBan).map(([block,cells])=>({block,cells}))).filter(row=>row.cells.length);
  const settings={...parameterDefaults(model,calendar),...options,calendar,
    buja:options.buja??model.buja,gangsa:options.gangsa??model.gangsa,startLimit:0};
  const enabled=POLICY_RULES.filter(({id})=>settings.rules?.[id]!==false);
  if(Object.keys(settings.gangsaDayCount).length)enabled.push(instructorDays);
  const hasAvailability=enabled.some(({id})=>id==='teacherAvailability');
  const availability=hasAvailability?settings.teacherAvailability:{};
  const splitExempt=enabled.some(({id})=>id==='artSplit')?settings.splitSubjects:[];
  let checks=0,unknown=0,timeouts=0;
  const report=(kind,causes=[])=>({kind,causes,checks,unknown,timeouts});
  const describe=({id,name},items=[])=>({rule:id,name,items:items.map(({label})=>label)});

  async function infeasible(rules,target,relaxed={}){
    signal?.throwIfAborted();
    checks++;
    onProgress?.({check:checks,target});
    signal?.throwIfAborted();
    const has=id=>rules.some(r=>r.id===id);
    const probe={
      ...settings,
      rules:Object.fromEntries(POLICY_RULES.map(({id})=>[id,id==='teacherAvailability'?hasAvailability:has(id)])),
      teacherAvailability:has('teacherAvailability')?availability:Object.fromEntries(Object.keys(availability).map(t=>[t,calendar])),
      gangsaDayCount:has('gangsaDayCount')?settings.gangsaDayCount:{},
      ...relaxed
    };
    const status=await solve(model,probe,{signal,searchOnly:{splitExempt}});
    signal?.throwIfAborted();
    if(status==='INFEASIBLE')return true;
    if(status==='OPTIMAL'||status==='FEASIBLE')return false;
    if(status!=='UNKNOWN'&&status!=='VALIDATION_ERROR')throw Error('원인 찾기 확인 오류: '+status);
    unknown++;
    if(status==='UNKNOWN')timeouts++;
    return false;
  }

  if(await infeasible([],'필수 규칙'))return report('required');
  if(!enabled.length)return report('undetermined');
  const itemSettings={...settings,teacherAvailability:availability};
  const alone=[];
  for(const rule of enabled)if(await infeasible([rule],rule.name)){
    const items=ruleItems(rule.id,model,itemSettings,splitExempt,blockRows);
    if(!items.length)return report('required');
    alone.push({rule,items});
  }

  if(!alone.length){
    let remaining=enabled;
    for(const rule of enabled){
      const trial=remaining.filter(r=>r!==rule);
      if(await infeasible(trial,rule.name+' 제외'))remaining=trial;
    }
    return remaining.length?report('combination',remaining.map(rule=>describe(rule))):report('required');
  }

  const causes=[];
  for(const {rule,items} of alone){
    const excluded=[];
    async function remove(batch){
      if(!batch.length)return;
      const skip=[...excluded,...batch].map(({id})=>id);
      const target=rule.name+' · '+batch[0].label+(batch.length>1?' 외 '+(batch.length-1)+'건':'')+' 제외';
      if(await infeasible([rule],target,relaxItems(rule.id,itemSettings,skip,blockRows)))excluded.push(...batch);
      else if(batch.length>1){
        const middle=Math.ceil(batch.length/2);
        await remove(batch.slice(0,middle));
        await remove(batch.slice(middle));
      }
    }
    const middle=Math.ceil(items.length/2);
    await remove(items.slice(0,middle));
    await remove(items.slice(middle));
    if(excluded.length===items.length)return report('required');
    causes.push(describe(rule,items.filter(item=>!excluded.includes(item))));
  }
  return report('single',causes);
}
