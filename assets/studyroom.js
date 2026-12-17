const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const localDate=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const timeFormat=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const time=v=>v?timeFormat.format(new Date(v)):'';
const field=(name,html)=>'<label>'+name+html+'</label>';
const button=(action,label,attrs='')=>'<button type="button" data-sr="'+action+'" '+attrs+'>'+label+'</button>';
const toggleGroup=(action,label,choices)=>'<div class="sr-toggle" role="group" aria-label="'+label+'">'+choices.map(([value,text],i)=>button(action,text,'data-value="'+value+'" aria-pressed="'+(!i)+'"')).join('')+'</div>';
const grades=[['','전체'],['1','1학년'],['2','2학년'],['3','3학년']];
const sortColumns=[['student_number','학번'],['name','이름'],['seat','좌석'],['first_at','제출']];
const listPreferences=()=>({grade:'',column:'student_number',descending:false});
const gradeRows=(rows,grade)=>grade?rows.filter(r=>r.student_number.startsWith(grade)):rows;
const refreshIntervals=[[15,'15초'],[30,'30초'],[60,'1분'],[120,'2분'],[300,'5분'],[0,'끄기']];
function monthRange(month){
 const from=month+'-01',first=new Date(from+'T00:00:00Z');
 const length=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
 return {from,to:month+'-'+length,length,start:first.getUTCDay()};
}
function place(button,{x,y}){
 button.style.gridColumn=(x+1)+' / span 4';
 button.style.gridRow=(y+1)+' / span 4';
}
function drawSeats(grid,{layoutVersion,layout}){
 if(grid.dataset.version===String(layoutVersion))return;
 grid.dataset.version=layoutVersion;
 grid.parentElement.setAttribute('aria-label',layout.seats.length+'석 배치표');
 grid.style.setProperty('--cols',layout.cols);
 grid.style.setProperty('--rows',layout.rows);
 grid.replaceChildren();
 for(const seat of layout.seats){
  const b=document.createElement('button');
  b.type='button';b.dataset.sr='seat';b.dataset.seat=seat.id;
  place(b,seat);
  b.innerHTML='<strong>'+seat.id+'</strong><span data-number hidden></span><span data-name hidden></span>';
  grid.append(b);
 }
}

function layoutEditor(settings,save,reload){
 const panel=document.createElement('section'),$=s=>panel.querySelector(s);
 panel.className='sr-layout';
 panel.innerHTML=`<h3>좌석 배치 <span data-count></span></h3>
  <div class="sr-toolbar">
   <label>가로 (칸)<input type="number" name="cols" min="4" max="80" required></label>
   <label>세로 (칸)<input type="number" name="rows" min="4" max="240" required></label>
   <button type="button" data-fit>자동 맞춤</button>
   <button type="button" data-add>좌석 추가</button>
   <button type="button" data-rename>번호 변경</button>
   <button type="button" data-remove>삭제</button>
  </div>
  <div class="sr-toolbar">
   <button type="button" data-reset>변경 취소</button>
   <button type="button" data-save class="primary">배치 저장</button>
   <span data-dirty></span>
   <button type="button" data-reload hidden>최신 배치 불러오기</button>
  </div>
  <p role="alert"></p>
  <p role="status"></p>
  <div class="sr-layout-scroll"><div class="sr-room" role="group" aria-label="좌석 편집"></div></div>`;
 const room=$('.sr-room'),status=$('[role=status]'),error=$('[role=alert]');
 const selected=new Set(),buttons=new Map();
 let draft,base,version,drag;
 const inside=({x,y})=>x>=0&&y>=0&&x+4<=draft.cols&&y+4<=draft.rows;
 const free=({x,y},others)=>others.every(s=>Math.abs(x-s.x)>=4||Math.abs(y-s.y)>=4);
 const dirty=()=>JSON.stringify(base)!==JSON.stringify(draft);
 function reset(data){
  base=data.layout;version=data.layoutVersion;draft=structuredClone(base);
  selected.clear();drag=null;
  $('[data-reload]').hidden=true;
  error.textContent='';
  rebuild();
 }
 function rebuild(){
  for(const key of ['cols','rows'])$('[name='+key+']').value=draft[key];
  buttons.clear();room.replaceChildren();
  for(const seat of draft.seats){
   const b=document.createElement('button');
   b.type='button';b.textContent=seat.id;b.dataset.id=seat.id;
   buttons.set(seat,b);room.append(b);
  }
  paint();
 }
 function paint(message=''){
  const outside=draft.seats.filter(s=>!inside(s));
  const invalid=!$('[name=cols]').validity.valid||!$('[name=rows]').validity.valid;
  // Keep outlying seats reachable while the room is being resized.
  for(const [key,axis,max] of [['cols','x',80],['rows','y',240]]){
   const size=Math.max(4,Math.min(max,draft[key]));
   room.style.setProperty('--'+key,size);
   room.style.setProperty('--extent-'+key,Math.max(size,...draft.seats.map(s=>s[axis]+4)));
  }
  for(const [s,b] of buttons){
   place(b,s);
   b.setAttribute('aria-pressed',selected.has(s));
   b.setAttribute('aria-label',s.id+'번 좌석, 가로 '+(s.x+1)+', 세로 '+(s.y+1)+(inside(s)?'':', 교실 밖'));
   b.classList.toggle('outside',!inside(s));
  }
  $('[data-count]').textContent=draft.seats.length+'석';
  $('[data-dirty]').textContent=dirty()?'저장 안 됨':'';
  $('[data-add]').disabled=draft.seats.length===99||invalid;
  $('[data-rename]').disabled=selected.size!==1;
  $('[data-remove]').disabled=!selected.size||selected.size===draft.seats.length;
  $('[data-save]').disabled=!dirty()||invalid||!!outside.length;
  $('[data-reset]').disabled=!dirty();
  error.textContent=invalid?'가로 4–80칸, 세로 4–240칸으로 입력하세요.':outside.length?'교실 밖 좌석 '+outside.map(s=>s.id).join(', '):'';
  status.textContent=message||(selected.size?[...selected].map(s=>s.id).join(', ')+'번 선택':'Shift+클릭으로 여러 좌석 선택 · 방향키로 1칸, Shift+방향키로 4칸 이동');
 }
 function select(seat,toggle=false){
  if(!toggle)selected.clear();
  if(selected.has(seat))selected.delete(seat);else selected.add(seat);
  paint();
 }
 function move(dx,dy){
  const others=draft.seats.filter(s=>!selected.has(s));
  const next=[...selected].map(s=>({s,x:s.x+dx,y:s.y+dy}));
  if(next.some(p=>!inside(p)||!free(p,others)))return paint('교실 안의 빈 자리로 이동하세요.');
  for(const {s,x,y} of next)Object.assign(s,{x,y});
  paint(next.map(({s,x,y})=>s.id+'번 가로 '+(x+1)+', 세로 '+(y+1)).join(' · '));
 }
 function add(){
  let n=1;
  while(draft.seats.some(s=>Number(s.id)===n))n++;
  for(let y=0;y<=draft.rows-4;y++)for(let x=0;x<=draft.cols-4;x++){
   if(!free({x,y},draft.seats))continue;
   const s={id:String(n).padStart(2,'0'),x,y};
   draft.seats.push(s);rebuild();select(s);buttons.get(s).focus();return;
  }
  paint('빈 자리가 없습니다. 교실을 넓히세요.');
 }
 function rename(){
  if(selected.size!==1)return paint('번호를 바꿀 좌석 하나를 선택하세요.');
  const [s]=selected,id=prompt('새 좌석 번호 (01–99)',s.id);
  if(id===null||id===s.id)return;
  if(!/^(0[1-9]|[1-9][0-9])$/.test(id)||draft.seats.some(s=>s.id===id))return paint('사용하지 않는 번호를 01부터 99까지 두 자리로 입력하세요.');
  s.id=id;rebuild();buttons.get(s).focus();
 }
 function remove(){
  if(selected.size===draft.seats.length)return paint('좌석은 하나 이상 남겨 두세요.');
  const index=draft.seats.indexOf([...selected][0]);
  draft.seats=draft.seats.filter(s=>!selected.has(s));selected.clear();
  rebuild();buttons.get(draft.seats[index]??draft.seats.at(-1)).focus();
 }
 panel.oninput=e=>{
  draft[e.target.name]=Number(e.target.value);paint();
 };
 $('[data-add]').onclick=add;
 $('[data-remove]').onclick=remove;
 $('[data-rename]').onclick=rename;
 $('[data-fit]').onclick=()=>{
  for(const [axis,key] of [['x','cols'],['y','rows']]){
   const min=Math.min(...draft.seats.map(s=>s[axis]));
   for(const s of draft.seats)s[axis]-=min;
   draft[key]=Math.max(...draft.seats.map(s=>s[axis]))+4;
  }
  rebuild();
 };
 $('[data-reset]').onclick=()=>reset({layout:base,layoutVersion:version});
 $('[data-save]').onclick=()=>save({layout:draft,expectedLayoutVersion:version});
 $('[data-reload]').onclick=reload;
 const target=e=>draft.seats.find(s=>s.id===e.target.dataset.id);
 room.onkeydown=e=>{
  const seat=target(e),delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(!seat||drag||(!delta&&e.key!=='Enter'&&e.key!=='Delete'))return;
  e.preventDefault();
  if(!selected.has(seat))select(seat);
  if(delta)move(...delta.map(v=>v*(e.shiftKey?4:1)));
  else if(e.key==='Enter')rename();else remove();
 };
 room.onclick=e=>{if(!e.detail&&target(e))select(target(e),e.shiftKey);};
 room.onpointerdown=e=>{
  const seat=target(e);
  if(!seat||drag||e.button!==0)return;
  if(e.shiftKey||!selected.has(seat))select(seat,e.shiftKey);
  if(!selected.has(seat))return;
  e.target.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,seat,shift:e.shiftKey};
 };
 function offset(e){
  const cell=parseFloat(getComputedStyle(room).gridTemplateColumns);
  return [Math.round((e.clientX-drag.x)/cell),Math.round((e.clientY-drag.y)/cell)];
 }
 room.onpointermove=e=>{
  if(drag?.id!==e.pointerId)return;
  const [dx,dy]=offset(e);
  for(const s of selected)buttons.get(s).style.translate='calc('+dx+' * var(--cell)) calc('+dy+' * var(--cell))';
 };
 room.onpointerup=room.onlostpointercapture=e=>{
  if(drag?.id!==e.pointerId)return;
  const [dx,dy]=offset(e),{seat,shift}=drag;drag=null;
  for(const s of selected)buttons.get(s).style.translate='';
  if(e.type!=='pointerup')return;
  if(dx||dy)move(dx,dy);else if(!shift)select(seat);
 };
 reset(settings);
 return {panel,dirty,reset,fail(e){
  error.textContent=e.message;
  if(e.code==='LAYOUT_CONFLICT')$('[data-reload]').hidden=false;
 }};
}

export function mountStudyroom(root,{request,admin=false}){
 const state={view:'current',dashboard:null,query:null,pending:null},$=s=>root.querySelector(s);
 const lists={current:listPreferences(),query:listPreferences()};
 root.className='studyroom';
 root.innerHTML='<div class="sr-heading"><h2>스터디룸</h2><span data-sr-test></span></div><p data-sr-error role="alert"></p><nav class="tabs" aria-label="스터디룸 메뉴">'+[['current','현재 출석'],['query','출석 조회'],...(admin?[['settings','운영 설정']]:[])].map(([v,l])=>button('view',l,'data-view="'+v+'"')).join('')+'</nav><section data-sr-content></section><dialog aria-labelledby="sr-dialog-title"></dialog>';
 const content=$('[data-sr-content]'),dialog=$('dialog');let busy=false,searchTimer,searchTicket=0,queued=null;
 let refreshSeconds=30,refreshTimer;
 function scheduleRefresh(){
  clearInterval(refreshTimer);
  if(refreshSeconds)refreshTimer=setInterval(()=>{
   if(root.isConnected&&!document.hidden&&!dialog.open&&state.view==='current'&&!busy)run(refresh);
  },refreshSeconds*1000);
 }
 async function api(op,args={}){return request('studyroom',{op,...args});}
 async function run(fn,queue=false){if(busy){if(queue)queued=fn;return;}busy=true;root.setAttribute('aria-busy','true');$('[data-sr-error]').textContent='';try{await fn();}catch(e){$('[data-sr-error]').textContent=e.message;}finally{busy=false;root.setAttribute('aria-busy','false');if(queued){const next=queued;queued=null;run(next);}}}
 function renderCurrent(){
  content.innerHTML='<div class="sr-toolbar sr-attendance-toolbar"><strong data-sr-session></strong>'+toggleGroup('display','보기',[['seats','좌석'],['list','목록']])+button('refresh','새로고침','class="sr-current-refresh"')+'</div><div class="sr-count"><span data-sr-count></span><div data-sr-grades hidden>'+toggleGroup('grade','학년',grades)+'</div></div><div class="sr-seat-scroll" tabindex="0"><div class="sr-seat-grid"></div></div><div class="sr-table" data-sr-list hidden></div>';
  paintCurrent();
 }
 function paintCurrent(){
  const d=state.dashboard;if(!d||state.view!=='current')return;
  drawSeats($('.sr-seat-grid'),d);
  $('[data-sr-session]').textContent=d.current?d.current.label+' · '+d.current.date+(d.enabled?'':' · 접수 중지'):'접수 중인 회차 없음';
  const bySeat=new Map(d.rows.map(r=>[r.seat,r]));
  for(const b of root.querySelectorAll('[data-sr="seat"]')){
   const r=bySeat.get(b.dataset.seat),number=b.querySelector('[data-number]'),name=b.querySelector('[data-name]');
   b.classList.toggle('occupied',Boolean(r));
   b.querySelector('strong').hidden=Boolean(r);
   number.hidden=name.hidden=!r;
   number.textContent=r?.student_number||'';
   name.textContent=r?.name||'';
   b.title='좌석 '+b.dataset.seat+' · '+(r?r.student_number+' '+r.name:'빈 좌석');
   b.setAttribute('aria-label',b.title);
  }
  paintCurrentList();
 }
 function showGrades(show,grade){
  const toolbar=$('[data-sr-grades]');toolbar.hidden=!show;
  for(const b of toolbar.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.value===grade));
 }
 function paintCurrentList(){
  const list=$('[data-sr-list]'),d=state.dashboard,grade=list.hidden?'':lists.current.grade;
  showGrades(!list.hidden,grade);
  if(!d)return;
  const rows=gradeRows(d.rows,grade);
  $('[data-sr-count]').textContent=(grade?grade+'학년 '+rows.length+'명 / 전체 '+d.rows.length+'명':'출석 '+d.rows.length+'명')+' · '+time(d.serverAt);
  if(!list.hidden)replaceRows(list,table(rows));
 }
 function replaceRows(container,html){
  const selectors='[data-sr="sort"]',focused=document.activeElement;
  const index=focused?.matches(selectors)?Array.from(container.querySelectorAll(selectors)).indexOf(focused):-1;
  container.innerHTML=html;
  if(index>=0)container.querySelectorAll(selectors)[index]?.focus({preventScroll:true});
 }
 function table(rows,query=false){
  if(!rows.length)return '<p class="sr-empty">기록 없음</p>';
  const {column,descending}=lists[query?'query':'current'];
  const sorted=rows.toSorted((a,b)=>{
   const compare=column==='first_at'?Date.parse(a.first_at)-Date.parse(b.first_at):a[column].localeCompare(b[column],column==='name'?'ko':undefined);
   return (descending?-compare:compare)||a.student_number.localeCompare(b.student_number);
  });
  const headers=sortColumns.map(([key,label])=>'<th scope="col"'+(key===column?' aria-sort="'+(descending?'descending':'ascending')+'"':'')+'>'+button('sort',label,'data-value="'+key+'"')+'</th>').join('')+'<th scope="col">비고</th>';
  const body=sorted.map(r=>{
   const record='data-id="'+esc(r.id)+'"';
   const name=query&&!state.person?button('studentCalendar',esc(r.name),record+' class="sr-student-link"'):esc(r.name);
   const cells=[esc(r.student_number),name,esc(r.seat),time(r.first_at)].map(value=>'<td>'+value+'</td>').join('');
   return '<tr>'+cells+'<td class="sr-note sr-query-note"><button type="button" data-sr="readNote" '+record+' aria-label="'+esc(r.student_number+' '+r.name+' 비고 편집'+(r.note?' · '+r.note:''))+'" title="비고 편집">'+esc(r.note)+'</button></td></tr>';
  }).join('');
  return '<table'+(query?' class="sr-query-table"><colgroup><col style="width:17%"><col style="width:24%"><col style="width:12%"><col style="width:17%"><col style="width:30%"></colgroup>':'>')+'<thead><tr>'+headers+'</tr></thead><tbody>'+body+'</tbody></table>';
 }
 function groupedTable(rows){
  const dates=new Map();
  for(const r of rows){
   if(!dates.has(r.date))dates.set(r.date,new Map());
   const groups=dates.get(r.date);if(!groups.has(r.session_id))groups.set(r.session_id,[]);groups.get(r.session_id).push(r);
  }
  return dates.size?[...dates].map(([date,groups])=>'<section class="sr-day"><h3>'+esc(date)+'</h3>'+[...groups.values()].map(records=>'<h4>'+esc(records[0].label)+'</h4><div class="sr-table">'+table(records,true)+'</div>').join('')+'</section>').join(''):table([]);
 }
 async function refresh(){state.dashboard=await api('dashboard');const seconds=state.dashboard.refreshSeconds??30;if(seconds!==refreshSeconds){refreshSeconds=seconds;scheduleRefresh();}$('[data-sr-test]').textContent=state.dashboard.testLabel;paintCurrent();}
 function showDialog(html){dialog.innerHTML='<div class="sr-dialog-head"><h2 id="sr-dialog-title">'+html.title+'</h2>'+button('closeDialog','닫기')+'</div>'+html.body;if(!dialog.open)dialog.showModal();}
 function edit(r,seat='',noteOnly=false){
  const manual=!r;state.pending=null;state.editRevision=state.dashboard.revision;state.editRecordVersion=r?.version;state.editSessionId=state.dashboard.current?.id;
  const note=field('비고','<textarea name="note" rows="3" aria-describedby="sr-note-bytes">'+esc(r?.note||'')+'</textarea><span id="sr-note-bytes" class="sr-note-bytes" aria-live="polite"></span>');
  const seatField=field('좌석','<input name="seat" value="'+esc(r?.seat||seat)+'" pattern="(0[1-9]|[1-9][0-9])" maxlength="2" required>');
  const operations=field('작업','<select name="change"><option value="">작업 선택</option><option value="move">좌석 이동</option>'+(r?.state==='cancelled'?'<option value="restore">출석 복원</option>':'<option value="cancel">출석 취소</option>')+'</select>')+seatField;
  showDialog({title:manual?'수동 등록':esc(r.student_number+' '+r.name+' · 좌석 '+r.seat),body:'<form data-sr-form="change" data-id="'+esc(r?.id||'')+'">'+
   (manual?field('학번','<input name="studentNumber" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" required>')+seatField:'')+
   note+(manual||noteOnly?'':'<details class="sr-correction"><summary>출석 정정</summary>'+operations+'</details>')+
   '<button class="primary">저장</button>'+(noteOnly&&r.note?'<button value="delete" formnovalidate>삭제</button>':'')+'</form>'});
  validateNote($('textarea[name="note"]'));
 }
 function validateNote(input){
  const bytes=new TextEncoder().encode(input.value.trim()).length;
  input.setCustomValidity(bytes>150?'비고는 150byte 이내로 입력하세요.':'');
  $('#sr-note-bytes').textContent=bytes+' / 150 byte';
 }
 function renderQuery(){
  const month=localDate().slice(0,7);
  content.innerHTML='<form data-sr-form="search" class="sr-student-search">'+field('학생 검색','<input type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sr-search-options" name="search" placeholder="이름 또는 학번" maxlength="80" required>')+'<div class="sr-search-actions"><button type="submit">검색</button><button type="reset">초기화</button></div><div id="sr-search-options" data-sr-search-results role="listbox" aria-label="학생 검색 결과" hidden></div></form><div class="sr-query-person" data-sr-person hidden><h3 tabindex="-1"></h3>' + '</div><div class="sr-toolbar sr-attendance-toolbar sr-calendar-toolbar"><input type="month" name="month" aria-label="월 달력" value="'+month+'">'+
   toggleGroup('session','회차',[['','전체'],['오전','오전'],['오후','오후'],['야간','야간']])+
   '</div><table class="sr-calendar" data-sr-calendar aria-label="출석 달력"></table><div class="sr-list-toolbar" data-sr-grades hidden>'+toggleGroup('grade','학년',grades)+'</div><div data-sr-results></div><div class="sr-toolbar" data-sr-pages hidden>'+button('previous','이전')+button('next','다음')+'</div>';
  state.sessionLabel='';state.queryDay=null;state.person=null;state.selectedPerson=null;state.matches=[];
  return loadCalendar();
 }
 function clearSearch(){
  clearTimeout(searchTimer);searchTicket++;
  $('[name="search"]').setAttribute('aria-expanded','false');$('[data-sr-search-results]').hidden=true;
  $('[name="search"]').value='';$('[data-sr-search-results]').replaceChildren();state.matches=[];state.selectedPerson=null;
 }
 async function searchStudents(){
  clearTimeout(searchTimer);
  const input=$('[name="search"]'),search=input.value.trim(),ticket=++searchTicket;
  if(!search){clearSearch();return;}
  const list=$('[data-sr-search-results]');
  try{
   const result=await api('students',{search});
   if(ticket!==searchTicket||state.view!=='query'||input.value.trim()!==search)return;
   state.matches=result.students;
   list.innerHTML=state.matches.length?state.matches.map((person,index)=>button('searchStudent',esc(person.studentNumber+' '+person.name),'role="option" aria-selected="false" data-index="'+index+'"')).join(''):'<p class="sr-empty">검색 결과가 없습니다.</p>';
   list.hidden=false;input.setAttribute('aria-expanded','true');
  }catch(error){if(ticket===searchTicket)$('[data-sr-error]').textContent=error.message;}
 }
 root.addEventListener('input',e=>{
  if(e.target.name==='note'){validateNote(e.target);return;}
  if(e.target.name!=='search')return;
  state.selectedPerson=null;
  clearTimeout(searchTimer);searchTicket++;
  $('[data-sr-search-results]').hidden=true;e.target.setAttribute('aria-expanded','false');
  if(!e.target.value.trim()){clearSearch();return;}
  searchTimer=setTimeout(searchStudents,250);
 });
 root.addEventListener('keydown',e=>{
  if(e.target.name==='search'&&e.key==='ArrowDown'){
   const option=$('[data-sr-search-results]:not([hidden]) [role=option]');
   if(option){e.preventDefault();option.focus();}
  }
  if(e.key==='Escape'&&state.view==='query'){
   $('[data-sr-search-results]').hidden=true;$('[name="search"]').setAttribute('aria-expanded','false');
  }
 });
 root.addEventListener('pointerdown',e=>{
  if(state.view==='query'&&!e.target.closest('.sr-student-search')){
   clearTimeout(searchTimer);searchTicket++;
   $('[data-sr-search-results]').hidden=true;$('[name="search"]').setAttribute('aria-expanded','false');
  }
 });
 function pressButton(button){
  for(const other of content.querySelectorAll('[data-sr="'+button.dataset.sr+'"]'))other.setAttribute('aria-pressed',String(other===button));
 }
 async function loadCalendar(person=state.person){
  const monthInput=$('[name="month"]'),month=monthInput.value,{from,to,length,start}=monthRange(month);
  monthInput.disabled=true;
  let q;
  try{
   q=await api('query',{from,to,sessionLabel:state.sessionLabel,...(person?{personId:person.person_id}:{calendarOnly:true})});
  }finally{monthInput.disabled=false;}
  state.person=person;state.queryMonth=month;
  const personHeading=$('[data-sr-person]');
  personHeading.hidden=!person;
  personHeading.querySelector('h3').textContent=person?(person.student_number||person.studentNumber)+' '+person.name:'';
  const counts=new Map(q.calendar.map(x=>[x.date,x.records]));
  const weekdays=['일','월','화','수','목','금','토'];
  function dateCell(date){
   if(date<1||date>length)return '<td></td>';
   const day=month+'-'+String(date).padStart(2,'0'),count=counts.get(day);
   const label='<span>'+date+'</span>'+(count?'<strong data-sr-count-day>'+count+'</strong>':'');
   const attrs='class="sr-calendar-day'+(count?' has-record':'')+'" data-day="'+day+'"';
   return '<td>'+(person?'<div '+attrs+'>'+label+'</div>':button('day',label,attrs+' aria-pressed="'+(state.queryDay===day)+'" aria-label="'+day+(count?' 출석 '+count+'명':' 기록 없음')+'"'))+'</td>';
  }
  $('[data-sr-calendar]').innerHTML='<thead><tr>'+weekdays.map(day=>'<th scope="col">'+day+'</th>').join('')+'</tr></thead><tbody>'+
   Array.from({length:Math.ceil((start+length)/7)},(_,week)=>'<tr>'+weekdays.map((_,i)=>dateCell(week*7+i-start+1)).join('')+'</tr>').join('')+'</tbody>';
  if(person)return renderRecords(q);
  if(state.queryDay)return loadRecords();
  showGrades(false,lists.query.grade);
  $('[data-sr-results]').innerHTML='<p class="sr-empty">날짜를 선택하세요.</p>';
  $('[data-sr-pages]').hidden=true;
 }
 async function loadRecords(offset=0){
  const day=state.queryDay;
  const scope=state.person?{...monthRange(state.queryMonth),personId:state.person.person_id}:{from:day,to:day};
  const {from,to,personId}=scope;
  renderRecords(await api('query',{from,to,personId,sessionLabel:state.sessionLabel,offset,recordsOnly:true}));
 }
 function renderRecords(q){
  state.query=q;
  showGrades(!state.person,lists.query.grade);
  replaceRows($('[data-sr-results]'),groupedTable(gradeRows(q.rows,state.person?'':lists.query.grade)));
  $('[data-sr-pages]').hidden=!q.offset&&q.next===null;
  $('[data-sr="previous"]').disabled=!q.offset;
  $('[data-sr="next"]').disabled=q.next===null;
 }
 let editor,displayedSettings;
 async function saveSettings(op,args){
  await api(op,{...args,expectedRevision:displayedSettings.revision});
  displayedSettings.revision++;
  if(op==='configuration')displayedSettings.enabled=args.enabled;
  await refresh();
 }
 function updateLayout(args){
  run(async()=>{
   editor.panel.inert=true;
   try{
    const data=await api(args?'saveLayout':'settings',args);
    if(args&&displayedSettings.revision===data.baseRevision)displayedSettings.revision=data.revision;
    editor.reset(data);
    if(args)editor.panel.querySelector('[role=status]').textContent='배치를 저장했습니다.';
   }catch(e){editor.fail(e);return;}
   finally{editor.panel.inert=false;}
   await refresh();
  });
 }
 async function renderSettings(){
  const settings=await api('settings'),rules=settings.schedules[0]?JSON.parse(settings.schedules[0].definitions):[];
  displayedSettings={revision:settings.revision,enabled:settings.enabled};
  const interval='<form data-sr-form="refreshInterval" class="sr-toolbar"><label>자동 새로고침<select name="seconds">'+refreshIntervals.map(([seconds,label])=>'<option value="'+seconds+'"'+(seconds===settings.refreshSeconds?' selected':'')+'>'+label+'</option>').join('')+'</select></label><button>저장</button></form>';
  content.innerHTML='<h3>현재 출석</h3>'+interval+'<h3>접수</h3><form data-sr-form="enabled" class="sr-toolbar"><label class="sr-check"><input name="enabled" type="checkbox" '+(settings.enabled?'checked':'')+'>학생 접수 허용</label><button>저장</button></form><p>자동 마감 '+(state.dashboard.cronEnabled?'설정됨':'미설정')+(state.dashboard.lastRunAt?' · '+esc(state.dashboard.lastRunAt):'')+'</p>'+(state.dashboard.lastError?'<p role="alert">'+esc(state.dashboard.lastError)+'</p>':'')+'<h3>시정</h3><form data-sr-form="schedule">'+field('적용일','<input type="date" name="effectiveDate" value="'+(rules.length?new Date(Date.now()+33*3600000).toISOString().slice(0,10):localDate())+'" required>')+'<div class="sr-rules"></div><div class="sr-toolbar">'+button('addRule','회차 추가')+'<button class="primary">시정 저장</button></div></form><h3>자료</h3>'+button('export','출석 자료 내보내기');
  if(!editor?.dirty())editor=layoutEditor(settings,updateLayout,()=>updateLayout());
  $('[data-sr-form=schedule]').after(editor.panel);
  for(const r of rules.length?rules:[{}])addRule(r);
 }
 function addRule(r={}){const div=document.createElement('div');div.className='sr-rule';div.dataset.id=r.id||crypto.randomUUID();div.innerHTML=field('회차 이름','<input name="label" value="'+esc(r.label==='아침'?'오전':r.label||'')+'" maxlength="30" required>')+'<fieldset><legend>요일</legend>'+['월','화','수','목','금','토','일'].map((d,i)=>'<label class="sr-check"><input type="checkbox" value="'+(i+1)+'" '+(r.days?.includes(i+1)?'checked':'')+'>'+d+'</label>').join('')+'</fieldset>'+field('접수 시작','<input name="start" type="time" value="'+esc(r.start||'')+'" required>')+field('저장·초기화','<input name="end" type="time" value="'+esc(r.end||'')+'" required>')+button('removeRule','삭제');$('.sr-rules').append(div);}
 async function show(view){
  clearTimeout(searchTimer);searchTicket++;
  if(view==='settings'&&state.view!=='settings')content.replaceChildren();
  state.view=view;root.querySelectorAll('[data-sr="view"]').forEach(b=>b.setAttribute('aria-current',b.dataset.view===view?'page':'false'));
  if(view==='current'){renderCurrent();await refresh();}
  if(view==='query')await renderQuery();
  if(view==='settings'){await refresh();await renderSettings();}
 }
 root.addEventListener('change',e=>{
 if(e.target.name==='month'&&state.view==='query')run(()=>{
  if(!e.target.value)e.target.value=localDate().slice(0,7);
  state.queryDay=null;return loadCalendar();
 });});
 root.addEventListener('click',e=>{const b=e.target.closest('[data-sr]');if(!b)return;e.stopPropagation();if(b.dataset.sr==='searchStudent'){
  const person=state.matches[Number(b.dataset.index)];if(!person)return;
  clearTimeout(searchTimer);searchTicket++;state.selectedPerson=person;
  $('[name="search"]').value=person.studentNumber+' '+person.name;
  $('[data-sr-search-results]').hidden=true;$('[name="search"]').setAttribute('aria-expanded','false');
  $('[data-sr-form="search"] button[type="submit"]').focus();return;
 }if(b.dataset.sr==='closeDialog'){dialog.close();return;}
 if(['grade','sort'].includes(b.dataset.sr)){
  const prefs=lists[state.view],value=b.dataset.value;
  if(b.dataset.sr==='grade')prefs.grade=value;
  else{prefs.descending=prefs.column===value&&!prefs.descending;prefs.column=value;}
  if(state.view==='current')paintCurrentList();else renderRecords(state.query);
  return;
 }run(async()=>{
  const a=b.dataset.sr;if(a==='view')return show(b.dataset.view);if(a==='refresh')return refresh();if(a==='closeDialog')return dialog.close();if(a==='addRule')return addRule();if(a==='removeRule')return b.closest('.sr-rule').remove();
  if(a==='display'){pressButton(b);$('.sr-seat-scroll').hidden=b.dataset.value!=='seats';$('[data-sr-list]').hidden=b.dataset.value!=='list';return paintCurrent();}
  if(a==='session'){pressButton(b);state.sessionLabel=b.dataset.value;return loadCalendar();}
  if(a==='seat'){const r=state.dashboard?.rows.find(r=>r.seat===b.dataset.seat);if(r||state.dashboard?.current&&state.dashboard.enabled)return edit(r,b.dataset.seat);return;}
  if(a==='readNote'){const rows=state.view==='query'?state.query.rows:state.dashboard.rows;const row=rows.find(r=>r.id===b.dataset.id);if(row)return edit(row,'',true);}
  if(a==='day'){pressButton(b);state.queryDay=b.dataset.day;return loadRecords();}
  if(a==='studentCalendar'){
   const person=state.query.rows.find(r=>r.id===b.dataset.id);
   if(person){await loadCalendar(person);$('[data-sr-person] h3').focus();}
  }
  if(a==='next')return loadRecords(state.query.next);
  if(a==='previous')return loadRecords(Math.max(0,state.query.offset-200));
  if(a==='export'){const data=await api('export'),blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='studyroom-'+localDate()+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 },['view','session','day','next','previous','studentCalendar','display'].includes(b.dataset.sr));});
 root.addEventListener('reset',e=>{
  if(e.target.dataset.srForm!=='search')return;
  e.preventDefault();clearSearch();run(()=>loadCalendar(null),true);
 });
 root.addEventListener('submit',e=>{const f=e.target;if(!f.dataset.srForm)return;e.preventDefault();e.stopPropagation();if(f.dataset.srForm==='search'){
  const person=state.selectedPerson;
  if(!person){searchStudents();return;}
  run(async()=>{await loadCalendar(person);$('[data-sr-person] h3').focus();},true);return;
 }if(busy){$('[data-sr-error]').textContent='처리 중입니다. 잠시 후 다시 실행하세요.';return;}run(async()=>{
  const kind=f.dataset.srForm;
  if(kind==='change'){
   const args={change:(f.querySelector('details[open]')?f.elements.change?.value:'')||(f.dataset.id?'note':'manual'),recordId:f.dataset.id,studentNumber:f.elements.studentNumber?.value,seat:f.elements.seat?.value,note:e.submitter?.value==='delete'?'':f.elements.note.value};
   const signature=JSON.stringify(args);
   if(state.pending?.signature!==signature)state.pending={signature,id:crypto.randomUUID()};
   const saved=await api('change',{...args,requestId:state.pending.id,expectedRevision:state.editRevision,expectedRecordVersion:state.editRecordVersion,expectedSessionId:state.editSessionId});
   state.pending=null;dialog.close();
   if(state.view==='query'&&args.change==='note')return renderRecords({...state.query,rows:state.query.rows.map(row=>row.id===saved.id?{...row,...saved}:row)});
   return state.view==='query'?loadRecords(state.query.offset):refresh();
  }
  if(kind==='refreshInterval'){
   if(!admin)return;
   return saveSettings('refreshInterval',{seconds:Number(f.elements.seconds.value)});
  }
  if(kind==='enabled')return saveSettings('configuration',{enabled:f.elements.enabled.checked});
  if(kind==='schedule'){const definitions=Array.from(root.querySelectorAll('.sr-rule')).map(row=>({id:row.dataset.id,label:row.querySelector('[name="label"]').value,start:row.querySelector('[name="start"]').value,end:row.querySelector('[name="end"]').value,days:Array.from(row.querySelectorAll('input[type="checkbox"]:checked')).map(x=>Number(x.value))}));return saveSettings('configuration',{enabled:displayedSettings.enabled,schedule:{effectiveDate:f.elements.effectiveDate.value,definitions}});}
 });});
 scheduleRefresh();
 run(()=>show('current'));
 return {root,refresh:()=>run(refresh),dispose(){clearInterval(refreshTimer);clearTimeout(searchTimer);searchTicket++;queued=null;}};
}
