const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const blank=()=>({rooms:Array.from({length:12},(_,i)=>({id:'room-'+i,label:(i+1)+'반',classNum:String(i+1)})),grades:['3','2'].map(grade=>({grade,homerooms:{},blocks:[]}))});
const consignedPreference='timetable.allocation.excludeConsigned';
export function mountAllocation(root,initial,{admin,request,onRoster,onSaved,print,loadXlsx,onError}){
 let data=initial,board=structuredClone(data.board||blank()),sections=data.sections,dirty=false,grade=board.grades[0]?.grade||'3',query='',paper='A3',dialog,returnFocus;
 let excludeConsigned=false;
 try{excludeConsigned=localStorage.getItem(consignedPreference)==='true';}catch{}
 const section=c=>sections.find(s=>s.id===c?.sectionId)||c||{},current=()=>board.grades.find(g=>g.grade===grade),names=c=>(c?.teachers||[]).join(', ');
 const field=(label,id,value,extra='')=>'<div class="field"><label for="'+id+'">'+label+'</label><input id="'+id+'" value="'+esc(value)+'" '+extra+'></div>';
 function countLabel(c){
  const count=c?.sectionId&&data.counts?.[c.sectionId];
  return Number.isInteger(count)?(count-(excludeConsigned?(data.consignedCounts?.[c.sectionId]??0):0))+'명':'';
 }
 function screenCell(g,b,r){
  const c=b.cells[r.id],course=section(c),count=countLabel(c);
  let content='<span class="allocation-vacant" aria-hidden="true">—</span>';
  if(c){
   const title=esc(course.subject)+' <span>'+esc(course.code)+'</span>';
   const subject=!admin&&c.sectionId?'<button type="button" class="allocation-subject" data-alloc="roster" data-section="'+esc(c.sectionId)+'" aria-haspopup="dialog" aria-label="'+esc(g.grade+'학년 '+course.subject+' '+course.code+' 명렬표 열기')+'">'+title+'</button>':title;
   content='<strong>'+subject+'</strong><span class="allocation-teachers">'+esc(c.teachers.join(','))+'</span>';
   if(count)content+='<span class="allocation-count">'+count+'</span>';
  }
  const label=g.grade+'학년 '+b.code+' '+r.label+' '+(c?[course.subject,course.code,names(c),count].filter(Boolean).join(' '):'빈 교실')+' 배치 수정';
  return '<td'+(c?' data-allocation-lesson':'')+'>'+(admin?'<button class="allocation-cell" data-alloc="cell" data-grade="'+g.grade+'" data-code="'+esc(b.code)+'" data-room="'+esc(r.id)+'" aria-label="'+esc(label)+'">'+content+'</button>':content)+'</td>';
 }
 function table(){
  const grades=[...board.grades].sort((a,b)=>Number(b.grade)-Number(a.grade)),rooms=board.rooms;
  const periods=Math.max(3,...grades.flatMap(g=>g.blocks.map(b=>b.slots.length)));
  const bodies=grades.map(g=>{
   const heading='<tr class="allocation-grade-row"><th scope="rowgroup">'+g.grade+'학년</th>'+rooms.map(r=>'<td>'+esc(g.homerooms[r.id]||'')+'</td>').join('')+'</tr>';
   const rows=g.blocks.map(b=>'<tr data-allocation-block="'+esc(b.code)+'"><th scope="row">'+(admin?'<button data-alloc="block" data-grade="'+g.grade+'" data-code="'+esc(b.code)+'" aria-label="'+esc(g.grade+'학년 '+b.code+' '+b.slots.map(t=>t.day+t.period).join(', ')+' 시간블록 수정')+'">':'<span>')+esc(b.code)+'<span class="allocation-times">'+b.slots.map(t=>'<span class="allocation-time">'+t.day+t.period+'</span>').join(' ')+'</span>'+(admin?'</button>':'</span>')+'</th>'+rooms.map(r=>screenCell(g,b,r)).join('')+'</tr>').join('');
   return '<tbody data-allocation-grade="'+g.grade+'">'+heading+(rows||'<tr><td class="allocation-empty" colspan="'+(rooms.length+1)+'">시간블록을 추가해 주세요.</td></tr>')+'</tbody>';
  }).join('');
  return '<div class="allocation-scroll" tabindex="0" role="region" aria-label="전체 학년·교실 배치표"><table class="allocation-table" style="--allocation-periods:'+periods+'"><caption class="sr-only">이동수업 교실 배치표</caption><thead><tr><th scope="col">블록 / 교시</th>'+rooms.map(r=>'<th scope="col">'+esc(r.label)+'</th>').join('')+'</tr></thead>'+bodies+'</table></div>';
 }
 function printTable(){
  const times=Math.max(3,...board.grades.flatMap(g=>g.blocks.map(b=>b.slots.length)));
  const body=board.grades.map(g=>'<tr class="allocation-print-grade"><th colspan="'+(times+1)+'" scope="row">'+g.grade+'학년</th>'+board.rooms.map(r=>'<td>'+esc(g.homerooms[r.id]||'')+'</td>').join('')+'</tr>'+g.blocks.map(b=>'<tr><th scope="row">'+esc(b.code)+'</th>'+Array.from({length:times},(_,i)=>'<td class="allocation-print-time">'+(b.slots[i]?b.slots[i].day+b.slots[i].period:'')+'</td>').join('')+board.rooms.map(r=>{
   const c=b.cells[r.id],s=section(c),count=countLabel(c);
   return '<td>'+(c?'<strong>'+esc(s.subject)+' '+esc(s.code)+'</strong><span class="allocation-print-teachers">'+esc(names(c))+'</span>':'')+(count?'<span class="allocation-print-count">'+count+'</span>':'')+'</td>';
  }).join('')+'</tr>').join('')).join('');
  return '<div class="allocation-print"><h2>'+esc(data.meta.settings.academicYear+'학년도 '+data.meta.settings.semester+'학기 이동수업 교실 배치표')+'</h2><table class="allocation-print-table"><colgroup><col class="allocation-print-block">'+Array.from({length:times},()=>'<col class="allocation-print-period">').join('')+board.rooms.map(()=>'<col>').join('')+'</colgroup><thead><tr><th colspan="'+(times+1)+'">시간블록 / 교시</th>'+board.rooms.map(r=>'<th scope="col">'+esc(r.label)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
 }
 function render(){
  const oldScroll=root.querySelector('.allocation-scroll'),position=oldScroll?{left:oldScroll.scrollLeft,top:oldScroll.scrollTop}:null,focused=document.activeElement,focusKey=focused&&root.contains(focused)?{id:focused.id,action:focused.dataset.alloc,code:focused.dataset.code,room:focused.dataset.room,grade:focused.dataset.grade}:null;
  root.className='allocation-view';
  const consignedFilter='<label class="check-label allocation-consigned"><input id="allocation-exclude-consigned" type="checkbox" '+(excludeConsigned?'checked':'')+'>위탁학생 제외</label>';
  root.innerHTML='<div class="allocation-heading"><div><h2>이동수업 배치표</h2></div><div class="toolbar">'+(admin?'<span class="allocation-status" role="status">'+(dirty?'저장하지 않은 변경':'저장됨')+'</span><button data-alloc="save" class="primary" '+(!dirty?'disabled':'')+'>배치표 저장</button>':'')+'<button data-alloc="refresh">새로고침</button><label class="sr-only" for="allocation-paper">인쇄 용지</label><select id="allocation-paper"><option value="A3" '+(paper==='A3'?'selected':'')+'>A3 가로</option><option value="A4" '+(paper==='A4'?'selected':'')+'>A4 가로</option></select><button data-alloc="print">전체 한 장 인쇄</button></div></div><div class="allocation-filters"><div class="field allocation-search">'+field('과목·교사 검색','allocation-query',query,'type="search" autocomplete="off"').replace(/^<div class="field">|<\/div>$/g,'')+'</div>'+consignedFilter+'</div>'+(admin?'<div class="toolbar"><button data-alloc="block">시간블록 추가</button><button data-alloc="rooms">교실·담임 편집</button><button data-alloc="import">엑셀 불러오기</button><input id="allocation-file" type="file" accept=".xlsx,.xls" hidden></div>':'')+'<div id="allocation-grid">'+table()+'</div>';
  highlightMatches();
  const scroll=root.querySelector('.allocation-scroll');if(scroll&&position){scroll.scrollLeft=position.left;scroll.scrollTop=position.top;}
  if(focusKey){const target=focusKey.id?root.querySelector('#'+CSS.escape(focusKey.id)):Array.from(root.querySelectorAll('[data-alloc]')).find(el=>el.dataset.alloc===focusKey.action&&el.dataset.code===focusKey.code&&el.dataset.room===focusKey.room&&el.dataset.grade===focusKey.grade);target?.focus({preventScroll:true});}
 }
 function highlightMatches(){
  const table=root.querySelector('.allocation-table'),term=query.trim().toLowerCase(),rooms=new Set();
  for(const row of table.querySelectorAll('[data-allocation-block]')){
   let matched=false;
   for(const cell of row.querySelectorAll('[data-allocation-lesson]')){
    const match=!!term&&cell.textContent.toLowerCase().includes(term);
    cell.classList.toggle('allocation-match',match);
    if(match){rooms.add(cell.cellIndex);matched=true;}
   }
   row.cells[0].classList.toggle('allocation-match',matched);
  }
  for(const heading of table.tHead.rows[0].cells)heading.classList.toggle('allocation-match',rooms.has(heading.cellIndex));
 }
 function changed(){dirty=true;render();}
 function close(){if(!dialog)return;dialog.close();dialog.remove();dialog=null;const opener=returnFocus;returnFocus=null;opener?.focus({preventScroll:true});}
 function open(title,body,save){
  close();returnFocus=document.activeElement;dialog=document.createElement('dialog');dialog.className='allocation-dialog';const titleId='allocation-dialog-'+crypto.randomUUID();dialog.setAttribute('aria-labelledby',titleId);dialog.innerHTML='<form><div class="modal-head"><h2 id="'+titleId+'">'+esc(title)+'</h2><button type="button" data-cancel aria-label="닫기">닫기</button></div>'+body+'<p class="error" role="alert"></p><div class="form-footer"><button type="button" data-cancel>취소</button><button type="submit" class="primary">적용</button></div></form>';root.append(dialog);
  dialog.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=close);dialog.addEventListener('cancel',e=>{e.preventDefault();close();});dialog.querySelector('form').onsubmit=e=>{e.preventDefault();try{save(dialog);close();changed();}catch(error){dialog.querySelector('.error').textContent=error.message;}};dialog.showModal();
 }
 function editCell(code,id){
  const block=current().blocks.find(b=>b.code===code),cell=block.cells[id],s=section(cell),choices=sections.filter(s=>s.grade===grade&&/^([A-Za-z]+)/.exec(s.code)?.[1].toUpperCase()===code);
  open(grade+'학년 '+code+' · '+board.rooms.find(r=>r.id===id).label,'<div class="form-grid"><div class="field wide"><label for="allocation-existing">기존 분반 선택</label><select id="allocation-existing"><option value="">새 분반 작성</option>'+choices.map(c=>'<option value="'+esc(c.id)+'" '+(cell?.sectionId===c.id?'selected':'')+'>'+esc(c.subject+' '+c.code)+'</option>').join('')+'</select></div>'+field('과목','allocation-subject',s.subject||'','required maxlength="100"')+field('분반','allocation-code',s.code||code,'required maxlength="30"')+'<div class="wide">'+field('담당 교사','allocation-teachers',names(cell),'maxlength="1600" placeholder="예: 김교사, 이교사"')+'</div></div><label class="check-label allocation-remove"><input id="allocation-remove" type="checkbox">이 칸의 배치 삭제</label>',d=>{
   if(d.querySelector('#allocation-remove').checked){delete block.cells[id];return;}
   const sectionId=d.querySelector('#allocation-existing').value,subject=d.querySelector('#allocation-subject').value.trim(),sc=d.querySelector('#allocation-code').value.trim();if(!subject||!sc)throw Error('과목과 분반을 입력하세요.');
   const existing=sections.find(s=>s.id===sectionId);if(existing&&(existing.subject!==subject||existing.code!==sc))throw Error('기존 분반은 목록에서 선택하세요. 이름은 선택분반 메뉴에서 수정할 수 있습니다.');
   block.cells[id]={...(sectionId?{sectionId}:{}),subject,code:sc,teachers:d.querySelector('#allocation-teachers').value.split(/[,，\n]/).map(s=>s.trim()).filter(Boolean)};
  });
  dialog.querySelector('#allocation-existing').onchange=e=>{const s=sections.find(s=>s.id===e.target.value);dialog.querySelector('#allocation-subject').value=s?.subject||'';dialog.querySelector('#allocation-code').value=s?.code||code;};
 }
 function editBlock(code){
  const old=current()?.blocks.find(b=>b.code===code);
  open(old?grade+'학년 시간블록 수정':'시간블록 추가',(old?'':'<div class="field"><label for="allocation-edit-grade">학년</label><select id="allocation-edit-grade">'+['3','2','1'].map(g=>'<option value="'+g+'" '+(g===grade?'selected':'')+'>'+g+'학년</option>').join('')+'</select></div>')+field('시간블록','allocation-block',old?.code||'','required maxlength="8" placeholder="예: A"')+field('교시','allocation-slots',old?.slots.map(t=>t.day+t.period).join(', ')||'','placeholder="예: 화2, 수2, 금3"')+(old?'<label class="check-label allocation-remove"><input id="allocation-delete-block" type="checkbox">시간블록과 배치 삭제</label>':''),d=>{
   if(!old)grade=d.querySelector('#allocation-edit-grade').value;
   if(d.querySelector('#allocation-delete-block')?.checked){if(!confirm('이 시간블록의 배치를 모두 삭제할까요?'))throw Error('삭제를 취소했습니다.');current().blocks=current().blocks.filter(b=>b!==old);return;}
   const next=d.querySelector('#allocation-block').value.trim().toUpperCase();if(!/^[A-Z]+$/.test(next)||current()?.blocks.some(b=>b!==old&&b.code===next))throw Error('중복되지 않는 영문 시간블록을 입력하세요.');if(old&&next!==old.code&&Object.keys(old.cells).length)throw Error('배치가 있는 시간블록의 이름은 바꿀 수 없습니다.');
   const raw=d.querySelector('#allocation-slots').value.trim(),slots=raw?raw.split(/[,，\s]+/).filter(Boolean).map(v=>{const m=/^([월화수목금])([1-7])$/.exec(v);if(!m)throw Error('교시를 화2, 수2 형식으로 입력하세요.');return {day:m[1],period:Number(m[2])};}):[];
   if(!current())board.grades.push({grade,homerooms:{},blocks:[]});if(old){old.code=next;old.slots=slots;}else current().blocks.push({code:next,slots,cells:{}});
  });
 }
 function editRooms(){
  const grades=[...board.grades].sort((a,b)=>Number(b.grade)-Number(a.grade));
  open('교실·담임 편집','<div class="allocation-room-editor">'+[...board.rooms,{id:'',label:'',classNum:''}].map((r,i)=>'<div data-room-id="'+esc(r.id)+'" class="allocation-room-row">'+field(r.id?'교실명':'새 교실명','room-label-'+i,r.label,'maxlength="100"')+field('반 번호','room-class-'+i,r.classNum,'inputmode="numeric" maxlength="2"')+grades.map(g=>field(g.grade+'학년 담임','room-teacher-'+g.grade+'-'+i,g.homerooms[r.id]||'','maxlength="80" data-homeroom-grade="'+g.grade+'"')).join('')+(r.id?'<label class="check-label"><input type="checkbox" data-remove-room>삭제</label>':'')+'</div>').join('')+'</div>',d=>{
   const used=new Set(),homerooms=Object.fromEntries(grades.map(g=>[g.grade,{}])),rooms=[];
   d.querySelectorAll('[data-room-id]').forEach(row=>{if(row.querySelector('[data-remove-room]')?.checked)return;const inputs=row.querySelectorAll('input:not([type=checkbox])'),label=inputs[0].value.trim(),classNum=inputs[1].value.trim();if(!row.dataset.roomId&&!label)return;if(!label||used.has(label)||classNum&&!/^[1-9]\d?$/.test(classNum))throw Error('교실 이름과 반 번호를 확인하세요.');used.add(label);const r={id:row.dataset.roomId||crypto.randomUUID(),label,classNum};row.querySelectorAll('[data-homeroom-grade]').forEach(el=>{if(el.value.trim())homerooms[el.dataset.homeroomGrade][r.id]=el.value.trim();});rooms.push(r);});
   const removed=board.rooms.filter(r=>!rooms.some(n=>n.id===r.id));if(removed.some(r=>board.grades.some(g=>g.blocks.some(b=>b.cells[r.id])))&&!confirm('삭제한 교실의 배치도 함께 삭제할까요?'))throw Error('교실 삭제를 취소했습니다.');
   board.grades.forEach(g=>{removed.forEach(r=>g.blocks.forEach(b=>delete b.cells[r.id]));g.homerooms=homerooms[g.grade];});board.rooms=rooms;
  });
 }
 async function withBoardLock(work){
  // A showModal() editor stays interactive even when its parent is inert.
  if(root.inert||dialog)return;
  const action=root.querySelector('[data-alloc=refresh]:focus,[data-alloc=import]:focus')?.dataset.alloc;
  root.inert=true;root.setAttribute('aria-busy','true');
  try{await work();}
  finally{
   root.inert=false;root.setAttribute('aria-busy','false');
   if(action&&document.activeElement?.contains(root))root.querySelector('[data-alloc="'+action+'"]')?.focus({preventScroll:true});
  }
 }
 function refresh(){
  return withBoardLock(async()=>{
   if(dirty&&!confirm('저장하지 않은 배치표 변경을 버리고 새로고침할까요?'))return;
   const next=await request('allocation');
   data=next;board=structuredClone(next.board||blank());sections=next.sections;dirty=false;render();
  });
 }
 function focusRoster(sectionId){
  const button=root.querySelector('[data-alloc="roster"][data-section="'+CSS.escape(sectionId)+'"]');
  (button||root.querySelector('.allocation-scroll'))?.focus();
 }
 root.addEventListener('click',e=>{const el=e.target.closest('[data-alloc]');if(root.inert||!el||el.disabled)return;const action=el.dataset.alloc;
  (async()=>{
   if(el.dataset.grade)grade=el.dataset.grade;
   if(action==='cell'&&admin)editCell(el.dataset.code,el.dataset.room);
   if(action==='roster'&&!admin)await onRoster(el.dataset.section);
   if(action==='block'&&admin)editBlock(el.dataset.code);
   if(action==='rooms'&&admin)editRooms();
   if(action==='refresh')await refresh();
   if(action==='print')await print(printTable(),'allocation',paper);
   if(action==='import'&&admin)root.querySelector('#allocation-file').click();
   if(action==='save'&&admin)await withBoardLock(async()=>{
    el.disabled=true;
    try{const reply=await request('saveAllocation',{board:structuredClone(board),expectedTerm:data.meta.term,expectedRevision:data.meta.revision,patch:true,compact:true});dirty=false;onSaved(reply);data={...reply.allocation,meta:reply.meta};board=structuredClone(data.board);sections=data.sections;render();if(reply.result.warnings.length)onError(Error(reply.result.warnings.join('\n')));}
    finally{if(el.isConnected)el.disabled=false;}
   });
  })().catch(onError);
 });
 root.addEventListener('change',e=>{const el=e.target;if(el.id==='allocation-paper')paper=el.value;if(el.id==='allocation-file'&&el.files[0]){withBoardLock(async()=>{await loadXlsx();await import('./allocation-import.js?v='+(window.TIMETABLE_CONFIG?.assetVersion||'1'));const next=await TTAllocationImport.file(el.files[0]);if((dirty||data.board)&&!confirm('불러온 파일로 현재 배치표 초안을 바꿀까요? 저장 전까지 기존 자료는 유지됩니다.'))return;board=next;grade=next.grades[0].grade;query='';changed();}).catch(onError);}
  if(el.id==='allocation-exclude-consigned'){
   excludeConsigned=el.checked;
   try{localStorage.setItem(consignedPreference,String(excludeConsigned));}catch{}
   render();
  }
 });
 root.addEventListener('input',e=>{if(e.target.id==='allocation-query'){query=e.target.value;highlightMatches();}});
 render();return {get dirty(){return dirty;},get revision(){return data.meta.revision;},term:data.meta.term,refresh,focusRoster,destroy(){close();root.remove();}};
}
