export const RULE_CATEGORIES=[
  {id:'calendar',name:'수업 칸'},
  {id:'required',name:'필수 규칙'},
  {id:'roles',name:'교사 역할'},
  {id:'work',name:'교사 근무 규칙'},
  {id:'placement',name:'과목·블록 배치'},
  {id:'weights',name:'불편 가중치'},
];

export const REQUIRED_RULES=[
  '교사 실제 시간 중복 금지',
  '학급 수업 칸 빈칸·중복 없음',
  '블록 하루 1회·같은 학년 블록 중복 금지',
  '같은 세부분반·과목 슬롯 중복 금지',
  '2+1 결합 분반 시간 분리',
  '배당 시수 일치',
];

export const POLICY_RULES=[
  {id:'leadFridayFirst',category:'roles',name:'부장 제외 칸',description:'선택한 칸에서 부장 반수업을 제외합니다.',default:true},
  {id:'teacherAvailability',category:'roles',name:'교사별 배치 가능 칸',description:'지정한 교사의 반수업과 이동수업에 적용합니다. 강사가 아닌 교사는 체크한 요일마다 1시간 이상 배치됩니다.',default:true},
  {id:'firstLastDays',category:'work',name:'1·7교시 일수',description:'해당 교시가 있는 요일을 기준으로 셉니다.',default:true},
  {id:'dailyMin',category:'work',name:'하루 최소 시수',description:'수업이 있는 요일마다 적용합니다.',default:true},
  {id:'dailyMax',category:'work',name:'하루 최대 시수',description:'요일마다 상한을 지정합니다.',default:true},
  {id:'lunchBreak',category:'work',name:'점심 보장',description:'같은 날 1·2학년 4교시와 3학년 4교시를 함께 맡지 않습니다.',default:true},
  {id:'maxRun3',category:'work',name:'최대 3연강',description:'점심시간을 사이에 둔 수업도 연강으로 셉니다.',default:true},
  {id:'subjectOncePerDay',category:'placement',name:'같은 과목 하루 1회',description:'일반교사 반수업에 적용합니다. 허용 과목은 교시 차이 3 이상으로 하루 2회까지 배치합니다.',default:true},
  {id:'artSplit',category:'placement',name:'2시간 연강 + 다른 날 1시간',description:'4교시와 5교시는 연강으로 묶지 않습니다.',default:true},
  {id:'careerFridayFirst',category:'placement',name:'고정 배치',description:'지정한 반수업을 선택한 칸에 배치합니다.',default:true},
  {id:'dependents',category:'placement',name:'종속 과목',description:'주과목과 따르는 과목을 같은 시간에 배치하지 않습니다.',default:true},
  {id:'subjectNonOverlap',category:'placement',name:'과목 시간 겹침 금지',description:'묶음 안의 서로 다른 과목은 같은 요일·교시에 배치하지 않습니다.',default:true},
  {id:'blockTimeBan',category:'placement',name:'블록 금지 칸',description:'선택한 칸에 해당 블록을 배치하지 않습니다.',default:true},
];
export const DAYS=['월','화','수','목','금'];
export const PERIODS=[1,2,3,4,5,6,7];
export const GRID=DAYS.flatMap((_,d)=>PERIODS.map(p=>[d,p]));
export const PBD=[[2,3,4,5,6,7],PERIODS,[1,2,3,4],PERIODS,PERIODS];
export const RT={'1':[0,1,2,3,4,6,7,8],'2':[0,1,2,3,4,6,7,8],'3':[0,1,2,3,5,6,7,8]};
export const DEFAULT_CALENDAR=PBD.flatMap((ps,d)=>ps.map(p=>[d,p]));
export const DAILY_MAX=[4,5,3,5,5];
export const FIRST_LAST={first:[2,3],last:[2,3]};

export const hasCell=(cells,d,p)=>cells.some(([day,period])=>day===d&&period===p);
export function calendarDays(cells=DEFAULT_CALENDAR){
  return DAYS.map((_,d)=>PERIODS.filter(p=>hasCell(cells,d,p)));
}
export function realPeriods(periods){
  return periods.flatMap(p=>p===4?[4,5]:[RT['1'][p]]);
}
export function realTimeCounts(cells,grades){
  const times=DAYS.map(()=>new Set());
  for(const [d,p] of cells)for(const grade of grades)times[d].add(RT[grade][p]);
  return times.map(day=>day.size);
}
export function firstLastPeriods(byDay,firstLast){
  return [['f1',1,1,firstLast.first],['f7',7,8,firstLast.last]].map(([tag,p,rt,range])=>
    [tag,byDay.flatMap((ps,d)=>ps.includes(p)?[d]:[]),rt,range]);
}
export function coupledSectionGroups(blocks){
  const sections=new Map();
  for(const [i,{grade,block,div,blockLen,subject}] of blocks.entries()){
    const key=JSON.stringify([grade,block,div]);
    if(!sections.has(key))sections.set(key,{blockLen,subjects:new Map()});
    const {subjects}=sections.get(key);
    if(!subjects.has(subject))subjects.set(subject,[]);
    subjects.get(subject).push(i);
  }
  const groups=[];
  for(const {blockLen,subjects} of sections.values()){
    const partial=[...subjects.values()]
      .map(rows=>({rows,hours:rows.reduce((n,i)=>n+blocks[i].hours,0)}))
      .filter(({hours})=>hours<blockLen);
    if(partial.length>=2&&partial.reduce((n,{hours})=>n+hours,0)===blockLen){
      groups.push(partial.flatMap(({rows})=>rows));
    }
  }
  return groups;
}
export function ineligibleSplitSubjects(bans){
  const hours=new Map();
  for(const {grade,cls,subject,teacher,hours:n} of bans){
    const group=JSON.stringify([subject,grade,cls,teacher]);
    hours.set(group,(hours.get(group)??0)+n);
  }
  return new Set([...hours].filter(([,n])=>n!==3).map(([group])=>JSON.parse(group)[0]));
}
export function parameterDefaults(model,calendar=DEFAULT_CALENDAR){
  const friday=hasCell(calendar,4,1)?[[4,1]]:[];
  const career=[...new Set(model.bans.filter(r=>r.grade==='3'&&r.subject.includes('진로')).map(r=>r.subject))];
  const ineligible=ineligibleSplitSubjects(model.bans);
  return {
    calendar:DEFAULT_CALENDAR,
    leadExclusion:{cells:friday,exceptSubjects:[...new Set(model.bans.filter(r=>r.subject.includes('진로')).map(r=>r.subject))]},
    firstLastDays:FIRST_LAST,dailyMin:2,dailyMax:DAILY_MAX,
    splitSubjects:[...new Set(model.bans.filter(r=>r.art===true&&!ineligible.has(r.subject)).map(r=>r.subject))],
    fixedPlacements:career.map(subject=>({grade:'3',subject,cells:friday})),
    teacherAvailability:{},teacherDayHours:{},nonOverlapGroups:[],
  };
}
export function resultParameters(model,options){
  const canonical=(k,value)=>{
    if(Array.isArray(value)){
      const items=value.map(v=>canonical('',v));
      return ['dailyMax','first','last'].includes(k)||value.every(Number.isInteger)?items:[...new Set(items.map(v=>JSON.stringify(v)))].sort();
    }
    if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(k,value[k])]));
    return value;
  };
  const result={...options};
  for(const [k,value] of Object.entries(parameterDefaults(model,options.calendar))){
    if(JSON.stringify(canonical(k,options[k]))===JSON.stringify(canonical(k,value)))delete result[k];
  }
  for(const id of ['teacherAvailability','subjectNonOverlap'])if(result.rules?.[id]===true){
    result.rules={...result.rules};delete result.rules[id];
  }
  return result;
}
