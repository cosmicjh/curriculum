import {assertState,letter} from '../../shared/domain.js';
import {demoState} from './demo.js';

export function fitState(){
  const state=demoState();
  state.school.grades=[
    {grade:1,classCount:11,movingCount:0},
    {grade:2,classCount:12,movingCount:6},
    {grade:3,classCount:10,movingCount:9}
  ];
  for(const key of ['departments','teachers','courses','groups','assignments'])state[key]=[];
  for(let d=1;d<=12;d++){
    const id='d'+d,teacherCount=d===1?16:d===2?10:d<=6?8:7,courseCount=d===1?18:d===2?12:8;
    state.departments.push({id,name:'가상교과 '+d,status:'draft',sourceTotal:null,note:''});
    for(let t=0;t<teacherCount;t++){
      const teacherId=id+'-t'+t,rows=[{id:teacherId+'-r0',courseId:id+'-c'+t}];
      if(t===1)rows.push({id:teacherId+'-r1',courseId:id+'-c2'});
      if(t===2)rows.push({id:teacherId+'-r1',courseId:''});
      state.teachers.push({id:teacherId,deptId:id,name:'가상교사 '+d+'-'+t,targetHours:null,sourceTotal:null,rows});
    }
    for(let c=0;c<courseCount;c++){
      const courseId=id+'-c'+c,grade=c<2?2:c%3+1,columns=state.school.grades[grade-1];
      state.courses.push({id:courseId,deptId:id,name:'가상과목 '+c,grade,baseHours:3,credits:3,kind:'subject'});
      for(let n=0;n<columns.classCount+columns.movingCount;n++){
        const moving=n>=columns.classCount,label=moving?grade+letter(n-columns.classCount+1):grade+'-'+(n+1);
        const groupId=courseId+'-g'+n,split=c===0&&label==='2C';
        const slots=(split?[label+'1',label+'2']:[label]).map((label,i)=>({id:groupId+'-s'+i,label,hours:3}));
        const teacherId=id+'-t'+(c<teacherCount?c:3);
        state.groups.push({id:groupId,courseId,label,kind:moving?'moving':'homeroom',legacy:[],slots,review:false,sourceHours:null,sourceCell:null});
        if(n<6||split)for(const slot of slots)state.assignments.push({teacherId,sectionId:slot.id,hours:3});
      }
    }
  }
  return assertState(state);
}
