import {DEFAULT_CALENDAR,DAYS,realTimeCounts,parameterDefaults} from './timetable-rules.js';

export function diagnoseModel(model,options){
  const calendar=options.calendar??DEFAULT_CALENDAR,defaults=parameterDefaults(model,calendar);
  const rules=options.rules??{},availability=rules.teacherAvailability===false?{}:options.teacherAvailability??{};
  const days=new Set(calendar.map(([d])=>d));
  const minimum=(options.dailyMin??defaults.dailyMin)*days.size;
  const maxima=options.dailyMax??defaults.dailyMax;
  const maximum=[...days].reduce((total,d)=>total+maxima[d],0);
  const {first,last}=options.firstLastDays??defaults.firstLastDays;
  const instructors=new Set(model.gangsa),gradesByTeacher=new Map(model.teachers.map(t=>[t,new Set()]));
  for(const {teacher,grade} of [...model.bans,...model.blocks])gradesByTeacher.get(teacher).add(grade);

  const warnings=[];
  const warn=(rule,target,message,item=target)=>warnings.push({rule,item,target,message});
  const warnCombination=(rule,target,message)=>warnings.push({rule,item:target,target,message,requiresRuleCombination:true});
  for(const [teacher,grades] of gradesByTeacher){
    const hours=Object.hasOwn(model.teacherTotal,teacher)?model.teacherTotal[teacher]:0;
    const restricted=Object.hasOwn(availability,teacher);
    const specified=restricted&&Object.hasOwn(options.teacherDayHours??{},teacher)?options.teacherDayHours[teacher]:[];
    if(!instructors.has(teacher)){
      if(rules.dailyMax!==false)for(const [d,n] of specified.entries()){
        if(n!==null&&n>maxima[d])warnCombination('dailyMax',teacher,`${DAYS[d]}요일 지정 ${n}시간이 요일별 최대 ${maxima[d]}시간을 초과합니다.`);
      }
      if(!restricted&&rules.dailyMin!==false&&grades.size&&hours<minimum){
        warn('dailyMin',teacher,`주 ${hours}시간으로 하루 최소 시수에 필요한 ${minimum}시간을 채울 수 없습니다. 최소 시수를 낮추거나 배치 가능 칸을 지정하세요.`);
      }
      if(rules.dailyMax!==false&&hours>maximum){
        warn('dailyMax',teacher,`주 ${hours}시간이 요일별 최대 시수 합 ${maximum}시간을 초과합니다. 요일별 최대 시수를 늘리세요.`);
      }
      if(!restricted&&rules.firstLastDays!==false&&hours<first[0]+last[0]){
        warn('firstLastDays',teacher,`주 ${hours}시간으로 1·7교시 최소 일수에 필요한 ${first[0]+last[0]}시간을 채울 수 없습니다. 최소 일수를 줄이세요.`);
      }
    }
    if(restricted){
      const capacity=realTimeCounts(availability[teacher],grades).reduce((total,n)=>total+n,0);
      if(hours>capacity)warn('teacherAvailability',teacher,`주 ${hours}시간이 배치 가능 칸의 실시간 ${capacity}개를 초과합니다. 배치 가능 칸을 늘리세요.`);
    }
    if(instructors.has(teacher)&&Object.hasOwn(options.gangsaDayCount,teacher)){
      const count=options.gangsaDayCount[teacher];
      const workDays=specified.filter(n=>n>0).length;
      if(workDays>count)warnCombination('gangsaDayCount',teacher,`수업 시간이 지정된 출근 ${workDays}일이 상한 ${count}일을 초과합니다.`);
      const capacity=realTimeCounts(calendar,grades).sort((a,b)=>b-a).slice(0,count).reduce((total,n)=>total+n,0);
      if(hours>capacity)warn('gangsaDayCount',teacher,`주 ${hours}시간을 출근 상한 ${count}일의 실시간 ${capacity}개에 배치할 수 없습니다. 출근 가능 일수를 늘리세요.`);
    }
  }

  if(rules.subjectOncePerDay!==false){
    const groups=new Map();
    const split=new Set(options.splitSubjects??defaults.splitSubjects);
    for(const row of model.bans){
      const {grade,cls,subject,teacher,hours}=row;
      if(instructors.has(teacher)||(rules.artSplit!==false&&split.has(subject)))continue;
      const key=JSON.stringify([grade,cls,subject,teacher]);
      if(!groups.has(key))groups.set(key,{...row,hours:0});
      groups.get(key).hours+=hours;
    }
    for(const {grade,cls,subject,teacher,hours} of groups.values()){
      const daily=options.pairAllowList.includes(subject)?2:1,capacity=days.size*daily;
      if(hours>capacity)warn('subjectOncePerDay',`${grade}-${cls} ${subject} · ${teacher}`,`주 ${hours}시간이 하루 ${daily}회 배치 한도인 ${capacity}시간을 초과합니다. 같은 과목 하루 1회 규칙을 끄거나 배당을 조정하세요.`,teacher);
    }
  }

  if(rules.careerFridayFirst!==false)for(const [index,{grade,subject,cells}] of (options.fixedPlacements??defaults.fixedPlacements).entries()){
    const classes=new Map();
    for(const row of model.bans)if(row.grade===grade&&row.subject===subject){
      classes.set(row.cls,(classes.get(row.cls)??0)+row.hours);
    }
    for(const [cls,hours] of classes){
      if(hours>cells.length)warn('careerFridayFirst',`${grade}-${cls} ${subject}`,`주 ${hours}시간이 고정 배치 ${cells.length}칸을 초과합니다. 고정 배치 칸을 늘리거나 규칙을 끄세요.`,index);
    }
  }
  return warnings;
}
