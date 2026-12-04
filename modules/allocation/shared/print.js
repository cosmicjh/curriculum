import * as C from "./domain.js";
import {cleanXml} from './xml.js';

const escape=value=>cleanXml(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const parentOrder=group=>{const grade=Number(group.label[0]);if(group.kind==='homeroom')return grade*10000+Number(group.label.split('-')[1]);let n=0;for(const ch of group.label.slice(1))n=n*26+ch.charCodeAt(0)-64;return grade*10000+1000+n;};

function blankFormModel(state,deptId){
  const department=state.departments.find(d=>d.id===deptId);if(!department)throw new Error('인쇄할 교과군을 찾을 수 없습니다.');
  const courses=C.coursesOf(state,deptId),columns=[];
  for(const grade of [...state.school.grades].sort((a,b)=>a.grade-b.grade)){
    for(let i=1;i<=grade.classCount;i++)columns.push({label:`${grade.grade}-${i}`,grade:grade.grade,caption:String(i)});
    for(let i=1;i<=grade.movingCount;i++){const label=`${grade.grade}${C.letter(i)}`;columns.push({label,grade:grade.grade,caption:label});}
  }
  const notes=[];
  const plans=courses.map(course=>{
    const gs=C.groupsOf(state,course.id),lookup=new Map(gs.map(g=>[g.label,C.sum(g.slots.map(s=>s.hours))]));
    const sections=gs.filter(C.isSplitGroup).sort((a,b)=>parentOrder(a)-parentOrder(b)).map(g=>({parent:g.label,slots:g.slots.map(s=>({label:s.label,hours:s.hours})),total:lookup.get(g.label)}));
    if(sections.length)notes.push({course:course.name,grade:course.grade,sections});
    return {name:course.name,grade:course.grade,hours:columns.map(col=>lookup.get(col.label)??null),total:C.sum([...lookup.values()]),split:columns.map(col=>sections.some(g=>g.parent===col.label))};
  });
  const teacherCount=Math.max(1,C.teachersOf(state,deptId).length);
  return {department:department.name,school:state.school.name,year:state.school.year,semester:state.school.semester,columns,plans,notes,teacherCount,rowsPerTeacher:4,blankRowCount:teacherCount*4};
}

function printCharWidth(ch){
  if(ch.codePointAt(0)>127||/[MWmw@%&]/.test(ch))return 1;
  return /[A-Z]/.test(ch)?0.75:0.65;
}
const textUnits=value=>[...value].reduce((sum,ch)=>sum+printCharWidth(ch),0);
function wrapText(value,width,charWidth){
  return value.split(/\r\n?|\n/).flatMap(source=>{
    const lines=[];
    let line='',units=0;
    for(const word of source.match(/\s+|\S+/g)||[]){
      const wordUnits=[...word].reduce((sum,ch)=>sum+charWidth(ch),0);
      if(line&&units+wordUnits>width&&word.trim()){
        lines.push(line);line='';units=0;
      }
      for(const ch of word){
        const next=charWidth(ch);
        if(line&&units+next>width){lines.push(line);line='';units=0;}
        line+=ch;units+=next;
      }
    }
    return [...lines,line];
  });
}

function currentFormModel(state,deptId,unsaved=false){
  const model=blankFormModel(state,deptId),extraNotes=[],departmentTeachers=C.teachersOf(state,deptId);
  const allocationsByTeacher=new Map(departmentTeachers.map(teacher=>[teacher.id,new Map()]));
  for(const {teacherId,sectionId,hours} of state.assignments){
    const allocations=allocationsByTeacher.get(teacherId);
    if(allocations)allocations.set(sectionId,(allocations.get(sectionId)??0)+hours);
  }
  const teachers=departmentTeachers.map((teacher,ti)=>{
    const assignments=allocationsByTeacher.get(teacher.id);
    const rows=C.teacherRows(state,teacher.id).map(row=>{
      const course=state.courses.find(c=>c.id===row.courseId),groups=course?C.groupsOf(state,course.id):[];
      const values=model.columns.map(column=>{
        const group=groups.find(g=>g.label===column.label);if(!group)return {hours:null,split:false,pending:false,unavailable:true};
        const allocations=group.slots.map(slot=>({label:slot.label,hours:assignments.get(slot.id)||0})).filter(a=>a.hours);
        const pending=C.sum(group.legacy.filter(a=>a.teacherId===teacher.id).map(a=>a.hours)),hours=C.sum(allocations.map(a=>a.hours))+pending,split=C.isSplitGroup(group);
        if(hours&&split)extraNotes.push(`${C.teacherLabel(teacher,ti)} · ${course.name} (${course.grade}학년) ${group.label}: ${pending?pending+'시간 (실제 분반 미지정)':allocations.map(a=>a.label+' '+a.hours+'시간').join(' + ')}`);
        else if(pending)extraNotes.push(`${C.teacherLabel(teacher,ti)} · ${course.name} ${group.label}: ${pending}시간 (실제 분반 미지정)`);
        return {hours:hours||null,split,pending:Boolean(pending)};
      });
      return {courseId:course?.id||'',name:course?`${course.name} (${course.grade}학년)`:'',values,total:C.sum(values.map(v=>v.hours||0))};
    });
    const unmatched=state.unmapped.filter(u=>u.teacherId===teacher.id&&u.deptId===deptId);
    if(unmatched.length)extraNotes.push(`${C.teacherLabel(teacher,ti)} · 과목 미연결 원본(교사 합계에 포함): ${unmatched.map(u=>`${u.sourceName} (${u.grade}학년) ${u.label} ${u.hours}시간`).join(' / ')}`);
    return {id:teacher.id,name:teacher.name,isLead:Boolean(teacher.isLead),rows,total:C.teacherHours(state,teacher.id)};
  });
  if(!teachers.length)teachers.push({id:'',name:'',isLead:false,rows:[{name:'',values:model.columns.map(()=>({hours:null,split:false,pending:false,unavailable:true})),total:0}],total:0});
  const request=state.departments.find(d=>d.id===deptId).request??'';
  return {...model,filled:true,unsaved:Boolean(unsaved),teachers,teacherCount:teachers.length,rowCount:C.sum(teachers.map(t=>t.rows.length)),blankRowCount:C.sum(teachers.map(t=>t.rows.filter(r=>!r.name).length)),extraNotes,request};
}

function formReferences(model){
  return [...model.notes.map(note=>`${note.course} (${note.grade}학년) | ${note.sections.map(g=>`${g.parent}: ${g.slots.map(s=>`${s.label} ${s.hours}시간`).join(' + ')} (합계 ${g.total}시간)`).join(' / ')}`),...(model.extraNotes||[])];
}

function noteColumns(lines,width,font,columns){
  const runs=[];
  let rows=0;
  const columnWidth=width/columns;
  const fitsColumn=line=>textUnits(line)*font<=columnWidth-48;
  // Keep wide lines on their own. Set consecutive short lines in column-major reading order.
  for(let start=0;start<lines.length;){
    let end=start+1,count=1;
    if(columns>1&&fitsColumn(lines[start])){
      while(end<lines.length&&fitsColumn(lines[end]))end++;
      count=Math.min(columns,end-start);
    }
    const lineCount=Math.ceil((end-start)/count);
    const usedColumns=Math.ceil((end-start)/lineCount);
    runs.push({lines:lines.slice(start,end),row:rows,lineCount,width:width/usedColumns});
    rows+=lineCount;
    start=end;
  }
  return {runs,rows};
}

function formSvg(model){
  const W=2810,H=1900,left=175,subject=350,total=105,start=120,gap=24,header=60,bodyRows=model.filled?model.rowCount:model.blankRowCount;
  const n=model.columns.length,cw=(W-left-subject-total)/Math.max(1,n),xSubject=left,xClasses=left+subject,xTotal=W-total;
  const referenceTexts=formReferences(model).map(cleanXml);
  const requestText=cleanXml(model.request??'');
  const freeHeight=H-40-start-header*2-gap;
  const noteGap=24,noteHeading=36,notePadding=20;
  const preferredRowHeight=30;
  const preferredTableHeight=(model.plans.length+bodyRows)*preferredRowHeight;
  const noteBoxHeight=(rows,step)=>noteHeading+notePadding+rows*step;
  function fitPage(scale){
    const font=(model.filled?26:22)*scale,step=30*scale;
    const wrapNote=value=>wrapText(value,(W-48)/font,printCharWidth);
    const referenceLines=referenceTexts.flatMap(wrapNote);
    const requestLines=requestText?wrapNote(requestText):[];
    let references=noteColumns(referenceLines,W,font,1),request=noteColumns(requestLines,W,font,1);
    for(let columns=1;columns<=5;columns++){
      if(columns>1){
        const nextReferences=noteColumns(referenceLines,W,font,columns);
        const nextRequest=noteColumns(requestLines,W,font,columns);
        if(nextReferences.rows<references.rows)references=nextReferences;
        if(nextRequest.rows<request.rows)request=nextRequest;
      }
      const referenceHeight=references.rows?noteGap+noteBoxHeight(references.rows,step):0;
      const requestHeight=noteGap+noteBoxHeight(Math.max(2,request.rows),step);
      const tableHeight=freeHeight-referenceHeight-requestHeight;
      if(tableHeight>=preferredTableHeight*scale)return {scale,font,step,references,request,tableHeight};
    }
  }
  let layout=fitPage(1);
  if(!layout){
    let min=0.5,max=1;
    while(!(layout=fitPage(min))){max=min;min/=2;}
    // Find the largest row and note sizes that fit together at the page's full width.
    for(let index=0;index<12;index++){
      const candidate=(min+max)/2,fit=fitPage(candidate);
      if(fit){layout=fit;min=candidate;}else max=candidate;
    }
  }
  const planHeight=preferredRowHeight*layout.scale;
  const rowHeight=Math.min(64,(layout.tableHeight-model.plans.length*planHeight)/bodyRows);
  const shapes=[],text=[];
  const rect=(x,y,w,h,fill='white',stroke='#777')=>shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`);
  const label=(value,x,y,width,size=24,anchor='middle',weight)=>{
    const content=String(value??'');if(!content)return;
    const estimate=textUnits(content)*size,available=Math.max(4,width-12),fit=estimate>available?` textLength="${available}" lengthAdjust="spacingAndGlyphs"`:'';
    const fontWeight=weight?` font-weight="${weight}"`:'';
    text.push(`<text x="${anchor==='start'?x+6:x+width/2}" y="${y}" font-size="${size}" text-anchor="${anchor}" dy="${size*.35}"${fontWeight}${fit}>${escape(content)}</text>`);
  };
  const cell=(x,y,w,h,value='',fill='white',size=24)=>{
    rect(x,y,w,h,fill);label(value,x,y+h/2,w,Math.min(size,h*.86));
  };
  const title=model.department+' 교과 시수배당표';
  label(title,0,26,W,40,'middle',600);
  label(`${model.school?model.school+' · ':''}${model.year}학년도 ${model.semester}학기`,0,86,W,24,'start');
  if(model.filled)text.push(`<text x="${W}" y="86" font-size="22" text-anchor="end" dy="7.7">${model.unsaved?'현재 입력본 · 미저장 내용 포함':'현재 입력본'}</text>`);
  let y=start;
  const headerCell=(x,y,w,h,value,size=24)=>cell(x,y,w,h,value,'#efefef',Math.min(size,h*.72));
  const headers=(first,second)=>{
    headerCell(0,y,left,header,first);headerCell(xSubject,y,subject,header,second);
    const bands=[];for(const col of model.columns){const band=bands.at(-1);if(band?.grade===col.grade)band.count++;else bands.push({grade:col.grade,count:1});}
    let offset=0;for(const band of bands){headerCell(xClasses+offset*cw,y,band.count*cw,26,`${band.grade}학년`,20);offset+=band.count;}
    model.columns.forEach((col,i)=>headerCell(xClasses+i*cw,y+26,cw,34,col.caption,23));headerCell(xTotal,y,total,header,'합계');y+=header;
  };
  headers('학년','개설 과목');
  for(const plan of model.plans){cell(0,y,left,planHeight,`${plan.grade}학년`);cell(xSubject,y,subject,planHeight,plan.name,'white',25);plan.hours.forEach((hours,i)=>cell(xClasses+i*cw,y,cw,planHeight,hours??'',plan.split[i]?'#dedede':hours===null?'#fafafa':'white'));cell(xTotal,y,total,planHeight,plan.total);y+=planHeight;}
  y+=gap;headers('교사명','담당 과목');
  const blankStart=y;
  if(model.filled){
    for(const teacher of model.teachers){
      const teacherY=y,blockHeight=rowHeight*teacher.rows.length;
      rect(0,y,left,blockHeight);rect(xTotal,y,total,blockHeight);
      label(teacher.name,0,y+blockHeight/2-(teacher.isLead?Math.min(12,blockHeight*.16):0),left,Math.min(26,blockHeight*(teacher.isLead?.35:.72)));
      if(teacher.isLead)label('부장',0,y+blockHeight/2+Math.min(20,blockHeight*.22),left,Math.min(18,blockHeight*.25));
      label(teacher.total||'',xTotal,y+blockHeight/2,total,Math.min(26,blockHeight*.72));
      for(const row of teacher.rows){
        cell(xSubject,y,subject,rowHeight,row.name,'white',23);
        row.values.forEach((value,i)=>cell(xClasses+i*cw,y,cw,rowHeight,value.hours===null?'':String(value.hours)+(value.pending?'*':''),value.split?'#dedede':'white',24));
        y+=rowHeight;
      }
      shapes.push(`<path d="M0 ${teacherY}H${W}" fill="none" stroke="#555" stroke-width="1.6"/>`);
    }
  }else{
  for(let t=0;t<model.teacherCount;t++){
    const teacherY=y;rect(0,y,left,rowHeight*4);rect(xTotal,y,total,rowHeight*4);
    for(let row=0;row<4;row++){rect(xSubject,y,subject,rowHeight);for(let i=0;i<n;i++)rect(xClasses+i*cw,y,cw,rowHeight);y+=rowHeight;}
    shapes.push(`<path d="M0 ${teacherY}H${W}" fill="none" stroke="#555" stroke-width="1.6"/>`);
  }
  }
  shapes.push(`<rect class="print-table-outline" x="0" y="${blankStart}" width="${W}" height="${y-blankStart}" fill="none" stroke="#555" stroke-width="1.6"/>`);
  function drawNote(heading,note,top,minLines=0){
    const height=noteBoxHeight(Math.max(minLines,note.rows),layout.step);
    shapes.push(`<rect x="1.5" y="${top}" width="${W-3}" height="${height}" fill="#fafafa" stroke="#444" stroke-width="3"/>`);
    shapes.push(`<rect x="3" y="${top+1.5}" width="${W-6}" height="${noteHeading-1.5}" fill="#eaeaea"/>`);
    const bodyTop=top+noteHeading;
    shapes.push(`<path d="M1 ${bodyTop}H${W-1}" fill="none" stroke="#aaa" stroke-width="1"/>`);
    text.push(`<text x="20" y="${top+18}" font-size="25" font-weight="600" dy="8.75">${heading}</text>`);
    for(const {lines,row,lineCount,width} of note.runs){
      const runTop=bodyTop+row*layout.step;
      lines.forEach((line,index)=>{
        const column=Math.floor(index/lineCount);
        const lineY=runTop+(index%lineCount+0.5)*layout.step;
        label(line,column*width+14,lineY,width-28,layout.font,'start');
      });
      for(let index=lineCount;index<lines.length;index+=lineCount){
        const x=index/lineCount*width;
        shapes.push(`<path d="M${x} ${runTop}v${lineCount*layout.step}" fill="none" stroke="#ddd" stroke-width="1"/>`);
      }
    }
    return top+height;
  }
  if(layout.references.rows)y=drawNote('참고사항',layout.references,y+noteGap);
  y=drawNote('요청사항',layout.request,y+noteGap,2);
  const purpose=model.filled?'현재 입력 내용':'빈 시수배당 양식';
  return `<svg xmlns="http://www.w3.org/2000/svg" class="blank-print-sheet${model.filled?' filled-print-sheet':''}" role="img" aria-label="${escape(model.department)} ${purpose}" viewBox="0 0 ${W} ${H}" width="281mm" height="190mm" data-teachers="${model.teacherCount}" data-blank-rows="${model.blankRowCount}" data-rows="${bodyRows}" data-content-bottom="${y}" style="font-family:'Pretendard Variable',Pretendard,-apple-system,BlinkMacSystemFont,'Segoe UI','Malgun Gothic',sans-serif;color:#111"><title>${escape(title)}</title><g>${shapes.join('')}</g><g fill="#111" xml:space="preserve">${text.join('')}</g></svg>`;
}

function blankFormSvg(state,deptId){return formSvg(blankFormModel(state,deptId));}
function currentFormSvg(state,deptId,unsaved=false){return formSvg(currentFormModel(state,deptId,unsaved));}
export {blankFormModel,blankFormSvg,currentFormModel,currentFormSvg,formReferences,wrapText};
