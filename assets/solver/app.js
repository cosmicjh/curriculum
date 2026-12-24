import {exportSolverModel} from '../course-allocation/shared/timetable-model.js';
import {DEFAULT_OPTIONS,validateModel,validateWarmStart} from '../course-allocation/shared/timetable-cpsat.js';
import {checkTimetable} from '../course-allocation/shared/timetable-checker.js';
import {diagnoseModel} from '../course-allocation/shared/timetable-diagnosis.js';
import {mergeBlockBanRows} from '../course-allocation/shared/timetable-cause-finder.js';
import {POLICY_RULES,REQUIRED_RULES,RULE_CATEGORIES,DAYS,PERIODS,DEFAULT_CALENDAR,hasCell,coupledSectionGroups,ineligibleSplitSubjects,parameterDefaults,resultParameters} from '../course-allocation/shared/timetable-rules.js';
import {teacherRows,makeWorkbook} from './excel.js';
import {storedResult} from './storage.js';

const cellValues=node=>[...node.querySelectorAll('[data-cell]:checked')].map(el=>el.value.split(',').map(Number));
const formNumber=el=>el.value===''?NaN:Number(el.value);
const fixedRows=root=>[...root.querySelectorAll('[data-fixed]')].map(row=>{
  const [grade,subject]=[...row.querySelectorAll('select')].map(el=>el.value);
  return {grade,subject,cells:cellValues(row)};
});
const teacherRowsInSettings=root=>[...root.querySelectorAll('[data-teacher-row]')].map(row=>({
  teacher:row.querySelector('[data-availability-teacher]').value,cells:cellValues(row),
  hours:[...row.querySelectorAll('[data-day-hours]')].map(el=>el.value===''?null:Number(el.value)),
}));
const blockBanRowsInSettings=root=>[...root.querySelectorAll('[data-block]')].map(row=>({
  block:row.querySelector('select').value,cells:cellValues(row),
})).filter(row=>row.block);
const weights=['over4','run3','lunch','firstlast'];
export function readControlOptions(root){
  const all=(selector,node=root)=>[...node.querySelectorAll(selector)];
  const byId=id=>root.querySelector('#'+id),numbers=id=>all('#'+id+' select').map(el=>Number(el.value));
  const buja=all('input[name="buja"]:checked').map(el=>el.value),gangsa=all('input[name="gangsa"]:checked').map(el=>el.value);
  const gangsaDayCount=Object.fromEntries(all('[data-gangsa-days]').filter(el=>gangsa.includes(el.dataset.teacher)&&Number(el.value)>0).map(el=>[el.dataset.teacher,Number(el.value)]));
  const pairAllowList=all('[data-pair] select').map(el=>el.value).filter(Boolean);
  const rules=Object.fromEntries(all('[data-policy-rule]').map(el=>[el.dataset.policyRule,el.value==='true']));
  const dependents=all('[data-dependent]').map(row=>({subject:row.querySelector('select').value,follows:all('input:checked',row).map(el=>el.value)})).filter(row=>row.subject);
  const nonOverlapGroups=all('[data-non-overlap]').map(row=>({scope:row.querySelector('select').value,subjects:all('input:checked',row).map(el=>el.value)}));
  const blockTimeBan=mergeBlockBanRows(blockBanRowsInSettings(root));
  const teacherRows=teacherRowsInSettings(root).filter(row=>row.teacher);
  const teacherAvailability=Object.fromEntries(teacherRows.map(row=>[row.teacher,row.cells]));
  const teacherDayHours=Object.fromEntries(teacherRows.filter(row=>row.hours.some(n=>n!==null)).map(row=>[row.teacher,row.hours]));
  const fixedPlacements=fixedRows(root).filter(row=>row.grade&&row.subject);
  const [firstMin,firstMax,lastMin,lastMax]=numbers('firstLastDays');
  return {buja,gangsa,rules,calendar:cellValues(byId('calendar')),leadExclusion:{cells:cellValues(byId('leadExclusion')),exceptSubjects:all('#exceptSubjects input:checked').map(el=>el.value)},
    firstLastDays:{first:[firstMin,firstMax],last:[lastMin,lastMax]},dailyMin:numbers('dailyMin')[0],dailyMax:numbers('dailyMax'),
    ...(byId('splitSubjects').hasAttribute('data-inherited')?{}:{splitSubjects:all('#splitSubjects input:checked').map(el=>el.value)}),fixedPlacements,teacherAvailability,...(Object.keys(teacherDayHours).length?{teacherDayHours}:{}),weights:Object.fromEntries(weights.map(k=>[k,Number(root.querySelector('#'+k).value)])),pairAllowList,gangsaDayCount,dependents,nonOverlapGroups,blockTimeBan,startLimit:formNumber(byId('startLimit'))};
}
export function readRunSettings(root){
  return {options:readControlOptions(root),limits:[1,2,3].map(i=>formNumber(root.querySelector('#limit'+i))),workers:formNumber(root.querySelector('#workers'))};
}

async function start(){
const $=id=>document.getElementById(id),presets={fast:[0,120,60,30],normal:[0,1800,600,120],thorough:[0,3600,1200,300]},timeIds=['startLimit','limit1','limit2','limit3'];
let model=null,result=null,saved=null,warm=null,worker=null,wake=null,loading=false,fileReading=false,loadId=0,fileId=0,stage='준비',began=0,stageBegan=0;
let causeInput=null,findingCause=false,loggingOut=false;
let summaryModel=null,exportIssues={errors:[],warnings:[]},issueCounts={errors:0,warnings:0};
const drafts=new Map();
let settingsBaseline='',settingsRevision=0,serverStatus='',settingsError='';
const esc=s=>String(s??'').replace(/[&<>"'\r]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','\r':'&#13;'}[c]));
function buildSettingsPanels(){
  for(const {id,name} of RULE_CATEGORIES){
    const panel=document.createElement('details');
    panel.className='settings-panel';panel.dataset.settingsPanel=id;
    panel.innerHTML=`<summary>${name}<span class="settings-summary" id="summary-${id}"></span></summary><div class="settings-body"></div>`;
    const body=panel.lastElementChild,template=$('settings-'+id);
    if(template)body.append(template.content.cloneNode(true));
    if(id==='required')body.innerHTML='<ul>'+REQUIRED_RULES.map(name=>`<li>${name}</li>`).join('')+'</ul>';
    for(const rule of POLICY_RULES.filter(rule=>rule.category===id)){
      const list=body.querySelector('[data-rule-list='+rule.id+']')??body.querySelector('[data-policy-rules]')??body;
      list.insertAdjacentHTML('beforeend',`<div class="settings-rule"><div class="settings-rule-control">
        <div><label for="rule-${rule.id}">${rule.name}</label><p class="hint" id="rule-help-${rule.id}">${rule.description}</p></div>
        <select id="rule-${rule.id}" data-policy-rule="${rule.id}" aria-describedby="rule-help-${rule.id}"><option value="true">사용</option><option value="false">사용 안 함</option></select>
      </div></div>`);
      const settings=$('settings-'+rule.id);
      if(settings)list.lastElementChild.append(settings.content.cloneNode(true));
    }
    $('settings-panels').append(panel);
  }
  $('summary-required').textContent=`${REQUIRED_RULES.length}개 항상 적용`;
}
function settingsSummaries(){
  const o=readControlOptions(document),changes=resultParameters(model,o);
  $('summary-calendar').textContent=o.calendar.length+'칸';
  for(const [id,keys] of Object.entries({roles:['leadExclusion','teacherAvailability','teacherDayHours'],work:['firstLastDays','dailyMin','dailyMax'],placement:['splitSubjects','fixedPlacements','nonOverlapGroups']})){
    const controls=$('summary-'+id).closest('details').querySelectorAll('[data-policy-rule]');
    const off=[...controls].filter(el=>el.value==='false').length;
    const base=id==='roles'?['부장 '+o.buja.length+'명','강사 '+o.gangsa.length+'명']:[controls.length+'개 중 '+(controls.length-off)+'개 사용'];
    if(off)base.push(off+'개 꺼짐');
    if(keys.some(k=>Object.hasOwn(changes,k)))base.push('세부값 변경');
    $('summary-'+id).textContent=base.join(' · ');
  }
  $('summary-weights').replaceChildren(...weights.map(id=>{
    const select=$(id),item=document.createElement('span');
    item.className='settings-weight';
    item.textContent=select.labels[0].firstChild.textContent+' '+select.selectedOptions[0].textContent;
    return item;
  }));
}
function message(s){$('message').textContent=s;}
function update(){
  const locked=!!worker||loading||fileReading||loggingOut;
  $('run').disabled=!model||issueCounts.errors>0||locked||!crossOriginIsolated;
  $('cancel').disabled=!worker;$('reload').disabled=locked;$('logout').disabled=loggingOut;
  for(const el of $('form').elements)if(!['run','cancel'].includes(el.id))el.disabled=locked||!model||el.hasAttribute('data-unavailable');
  $('warm-run').querySelector('[value=saved]').disabled=!saved;
  $('block-add').disabled=locked||!model?.blocks.length;
  $('cause-controls').hidden=!causeInput;
  $('cause-find').disabled=$('cause-seconds').disabled=!causeInput||locked;
}
function clearCause(){
  causeInput=null;
  $('cause-controls').hidden=true;
  $('cause-results').hidden=true;
}
const subjects=()=>[...new Set([...model.bans,...model.blocks].map(r=>r.subject))].sort((a,b)=>a.localeCompare(b,'ko'));
const banSubjects=grade=>[...new Set(model.bans.filter(r=>!grade||r.grade===grade).map(r=>r.subject))].sort((a,b)=>a.localeCompare(b,'ko'));
const blockNames=()=>[...new Set(model.blocks.map(r=>r.block))].sort((a,b)=>a.localeCompare(b,'ko'));
function selectOptions(items,current,placeholder='선택하세요'){
  const values=[...new Set([...items,...(current?[current]:[])])];
  return `<option value="">${placeholder}</option>`+values.map(v=>`<option value="${esc(v)}" ${v===current?'selected':''}>${esc(v)}${items.includes(v)?'':' (배당 없음)'}</option>`).join('');
}
function teacherChoices(role,selected){
  return [...model.teachers].sort((a,b)=>a.localeCompare(b,'ko')).map(t=>`<label class="teacher-choice"><input type="checkbox" name="${role}" value="${esc(t)}" ${selected.includes(t)?'checked':''}><span>${esc(t)}</span></label>`).join('');
}
function gangsaDays(o){
  $('gangsa-days').innerHTML=o.gangsa.map(t=>`<div class="gangsa-row"><span>${esc(t)} <span class="hint">주 ${[...model.bans,...model.blocks].filter(r=>r.teacher===t).reduce((n,r)=>n+r.hours,0)}시간</span></span><label>주당 출근 일수<select data-gangsa-days data-teacher="${esc(t)}" aria-label="${esc(t)} 주당 출근 일수"><option value="0">제한 없음</option>${[1,2,3,4,5].map(n=>`<option value="${n}" ${o.gangsaDayCount?.[t]===n?'selected':''}>${n}일</option>`).join('')}</select></label></div>`).join('')||'<p class="hint">지정된 강사가 없습니다.</p>';
}
function pairRow(subject=''){
  return `<div class="option-row" data-pair><label>과목<select aria-label="하루 2회 허용 과목">${selectOptions(subjects(),subject,'과목 선택')}</select></label><button type="button" data-remove aria-label="하루 2회 허용 과목 삭제">삭제</button></div>`;
}
function nonOverlapRow({scope='grade',subjects:selected=[]}={}){
  const allocated=new Set(subjects()),items=[...new Set([...allocated,...selected])];
  return `<div class="dependent-row" data-non-overlap><div class="option-row">
    <label>적용 범위<select><option value="grade">같은 학년</option><option value="school" ${scope==='school'?'selected':''}>전 학년</option></select></label>
    <button type="button" data-remove aria-label="과목 시간 겹침 금지 묶음 삭제">삭제</button></div>
    <fieldset class="follow-field"><legend>과목 · 2개 이상 선택</legend><div class="follow-grid">${items.map(s=>`<label class="teacher-choice"><input type="checkbox" value="${esc(s)}" ${selected.includes(s)?'checked':''}><span>${esc(s)}${allocated.has(s)?'':' (배당 없음)'}</span></label>`).join('')}</div></fieldset></div>`;
}
function dependentRow(dep={subject:'',follows:[]}){
  const choices=[...new Set([...subjects(),...dep.follows])];
  return `<div class="dependent-row" data-dependent><div class="option-row"><label>주과목<select aria-label="종속 주과목">${selectOptions(subjects(),dep.subject,'주과목 선택')}</select></label><span class="relation-arrow" aria-hidden="true">←</span><button type="button" data-remove aria-label="종속 과목 삭제">삭제</button></div><fieldset class="follow-field"><legend>따르는 과목 · 여러 개 선택</legend><div class="follow-grid">${choices.map(s=>`<label class="teacher-choice"><input type="checkbox" value="${esc(s)}" ${dep.follows.includes(s)?'checked':''}><span>${esc(s)}${subjects().includes(s)?'':' (배당 없음)'}</span></label>`).join('')}</div></fieldset></div>`;
}
function cellGrid(label,cells,calendar,editableCalendar=false,dayHeaders){
  return `<table class="ban-grid" ${dayHeaders?`aria-label="${label}"`:''} ${editableCalendar?'data-calendar-grid':''}>${dayHeaders?'':`<caption class="hint">${label}</caption>`}
    <thead><tr><th scope="col">교시</th>${DAYS.map((d,i)=>`<th scope="col">${dayHeaders?.[i]??d}</th>`).join('')}</tr></thead>
    <tbody>${PERIODS.map(p=>`<tr><th scope="row">${p}</th>${DAYS.map((d,i)=>{
      const unavailable=!editableCalendar&&!hasCell(calendar,i,p);
      return `<td class="${unavailable?'unavailable':''}"><input type="checkbox" data-cell value="${i},${p}" aria-label="${label} ${d} ${p}교시"
        ${unavailable?'disabled data-unavailable':hasCell(cells,i,p)?'checked':''}></td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
}
const choices=(subjects,selected,ineligible=new Set())=>subjects.map(s=>`<label class="teacher-choice"><input type="checkbox" value="${esc(s)}" ${selected.includes(s)?'checked':''}><span>${esc(s)}${ineligible.has(s)?' (주 3시간 요건 미충족)':''}</span></label>`).join('');
const numberSelect=(label,value,max)=>`<label>${label}<select aria-label="${label}">${Array.from({length:max+1},(_,n)=>`<option value="${n}" ${n===value?'selected':''}>${n}</option>`).join('')}</select></label>`;
function blockRow(block='',cells=[],calendar=cellValues($('calendar'))){
  return `<div class="block-row" data-block><div class="option-row"><label>블록<select aria-label="금지 시간 블록">${selectOptions(blockNames(),block,'블록 선택')}</select></label><button type="button" data-remove aria-label="블록 금지 칸 삭제">삭제</button></div>${cellGrid('체크한 칸은 배치 금지',cells,calendar)}</div>`;
}
function teacherRow(teacher='',cells=[],calendar=cellValues($('calendar')),hours=[]){
  const teachers=[...model.teachers].sort((a,b)=>a.localeCompare(b,'ko'));
  const dayHeaders=DAYS.map((day,d)=>`<button type="button" data-toggle-day="${d}">${day}</button>
    <select data-day-hours aria-label="${day}요일 수업 시간">
    <option value="">지정 없음</option>${Array.from({length:8},(_,n)=>`<option value="${n}" ${n===hours[d]?'selected':''}>${n}</option>`).join('')}</select>`);
  return `<div class="block-row" data-teacher-row><div class="option-row"><label>교사<select data-availability-teacher>${selectOptions(teachers,teacher,'교사 선택')}</select></label><button type="button" data-remove aria-label="교사 배치 가능 칸 삭제">삭제</button></div>
    ${cellGrid('교사 배치 가능 칸',cells,calendar,false,dayHeaders)}</div>`;
}
const dayCells=button=>[...button.closest('table').querySelectorAll(`[data-cell][value^="${button.dataset.toggleDay},"]:not([data-unavailable])`)];
function updateDayButtons(){
  for(const button of $('teacherAvailability').querySelectorAll('[data-toggle-day]')){
    const cells=dayCells(button);
    button.toggleAttribute('data-unavailable',!cells.length);
    button.setAttribute('aria-label',DAYS[button.dataset.toggleDay]+'요일 전체 '+(cells.length&&cells.every(input=>input.checked)?'해제':'선택'));
  }
}
function updateTeacherChoices(){
  const selects=[...$('teacherAvailability').querySelectorAll('[data-availability-teacher]')],used=new Set(selects.map(el=>el.value));
  for(const el of selects){
    for(const option of el.options)option.disabled=option.value!==el.value&&option.value!==''&&used.has(option.value);
    for(const select of el.closest('[data-teacher-row]').querySelectorAll('[data-day-hours]'))select.toggleAttribute('data-unavailable',!el.value);
  }
  updateDayButtons();
}
function fixedRow({grade='',subject='',cells=[]}={},calendar=cellValues($('calendar'))){
  const grades=[...new Set(model.bans.map(r=>r.grade))].sort();
  return `<div class="block-row" data-fixed><div class="option-row fixed-controls"><label>학년<select data-fixed-grade>${selectOptions(grades,grade,'학년 선택')}</select></label>
    <label>과목<select data-fixed-subject ${grade?'':'disabled data-unavailable'}>${selectOptions(grade?banSubjects(grade):[],subject,'과목 선택')}</select></label>
    <button type="button" data-remove aria-label="고정 배치 삭제">삭제</button></div>${cellGrid('고정 배치 칸',cells,calendar)}</div>`;
}
function syncCalendar(){
  const calendar=cellValues($('calendar'));let cleared=0;
  for(const input of $('settings-panels').querySelectorAll('.ban-grid:not([data-calendar-grid]) [data-cell]')){
    const outside=!hasCell(calendar,...input.value.split(',').map(Number));
    if(outside&&input.checked){input.checked=false;cleared++;}
    input.toggleAttribute('data-unavailable',outside);
    input.closest('td').classList.toggle('unavailable',outside);
  }
  $('calendar-status').textContent=cleared?'수업 칸 밖으로 나온 설정 '+cleared+'칸의 체크를 해제했습니다.':'';
}
function apply(o){
  const calendar=o.calendar??DEFAULT_CALENDAR,settings={...parameterDefaults(model,calendar),...o};
  $('calendar').innerHTML=cellGrid('수업 칸',calendar,calendar,true);
  $('calendar-status').textContent='';
  $('leadExclusion').innerHTML=cellGrid('부장 제외 칸',settings.leadExclusion.cells,calendar);
  $('exceptSubjects').innerHTML=choices(banSubjects(),settings.leadExclusion.exceptSubjects);
  $('splitSubjects').innerHTML=choices(banSubjects(),settings.splitSubjects,ineligibleSplitSubjects(model.bans));
  $('splitSubjects').toggleAttribute('data-inherited',!Object.hasOwn(o,'splitSubjects'));
  $('firstLastDays').innerHTML=[['1교시',settings.firstLastDays.first],['7교시',settings.firstLastDays.last]].map(([label,[min,max]])=>numberSelect(label+' 최소',min,5)+numberSelect(label+' 최대',max,5)).join('');
  $('dailyMin').innerHTML=numberSelect('하루 최소',settings.dailyMin,7);
  $('dailyMax').innerHTML=DAYS.map((day,d)=>numberSelect(day+' 최대',settings.dailyMax[d],7)).join('');
  $('fixedPlacements').innerHTML=settings.fixedPlacements.map(row=>fixedRow(row,calendar)).join('');
  $('teacherAvailability').innerHTML=Object.entries(settings.teacherAvailability).map(([t,cells])=>teacherRow(t,cells,calendar,Object.hasOwn(settings.teacherDayHours,t)?settings.teacherDayHours[t]:undefined)).join('');
  updateTeacherChoices();
  $('buja').innerHTML=teacherChoices('buja',o.buja??[]);$('gangsa').innerHTML=teacherChoices('gangsa',o.gangsa??[]);gangsaDays(o);
  for(const rule of POLICY_RULES)$('rule-'+rule.id).value=String(o.rules?.[rule.id]??rule.default);
  $('pairAllowList').innerHTML=(o.pairAllowList??[]).map(pairRow).join('');
  $('dependents').innerHTML=(o.dependents??[]).map(dependentRow).join('');
  $('nonOverlapGroups').innerHTML=settings.nonOverlapGroups.map(nonOverlapRow).join('');
  $('blockTimeBan').innerHTML=Object.entries(o.blockTimeBan??{}).map(([block,cells])=>blockRow(block,cells,calendar)).join('');
  for(const k of weights){const current=o.weights?.[k]??1,choices=[[0,'없음'],[1,'약함'],[3,'보통'],[6,'강함'],[10,'매우 강함']];if(!choices.some(([v])=>v===current))choices.push([current,'불러온 값']);$(k).innerHTML=choices.map(([v,label])=>`<option value="${v}" ${v===current?'selected':''}>${label} (${v})</option>`).join('');}
  if(o.startLimit!==undefined)$('startLimit').value=o.startLimit;
  filterTeachers();renderStats();settingsSummaries();
}
function checkSettings(){
  clearCause();
  if(!model)return;
  const {options,limits,workers}=readRunSettings(document);
  const checked=validateModel(model,options,limits),solverErrors=checked.errors;
  renderDiagnosis(solverErrors.length?[]:diagnoseModel(checked.model,checked.options));
  if(!Number.isInteger(workers)||workers<1||workers>32)solverErrors.push('워커 수는 1~32 정수로 입력하세요.');
  const errors=[...exportIssues.errors,...solverErrors],warnings=exportIssues.warnings;
  issueCounts={errors:errors.length,warnings:warnings.length};
  $('issue-summary').textContent='오류 '+errors.length+'건 · 경고 '+warnings.length+'건 보기';
  $('issues').innerHTML=[...errors,...warnings].map(e=>'<li>'+esc(e)+'</li>').join('');
  $('validation').textContent=model.source.term+(errors.length?' · 오류 '+errors.length+'건 · 설정과 배당을 확인하세요.':' · 점검 통과');
  if(solverErrors.length)$('issues').closest('details').open=true;
  renderStats();
}
function renderDiagnosis(warnings){
  const label=`진단 경고 ${warnings.length}건`;
  $('diagnosis-details').hidden=!warnings.length;
  $('diagnosis-summary').textContent=label;
  $('diagnosis-list').innerHTML=warnings.map(({target,message})=>`<li><strong>${esc(target)}</strong> · ${esc(message)}</li>`).join('');
  const status=warnings.length?`${label} · 해가 없을 수 있습니다`:'';
  if($('run-diagnosis').textContent!==status)$('run-diagnosis').textContent=status;
}
function renderStats(){
  if(!summaryModel)return;const m=summaryModel,total=rows=>rows.reduce((n,r)=>n+r.hours,0),blocks=g=>[...new Map(m.blocks.filter(r=>r.grade===g).map(r=>[r.block,r.blockLen])).values()];
  const items=[['교사 수',m.teachers.length],['총 시수',total(m.bans)+total(m.blocks)],['반수업 시수',total(m.bans)],['이동수업 시수',total(m.blocks)],
    ...['2','3'].map(g=>[g+'학년 블록',`${blocks(g).length}개 · ${blocks(g).reduce((a,b)=>a+b,0)}시간`]),
    ['2+1 결합',coupledSectionGroups(m.blocks).length+'개'],
    ['부장 수',model?document.querySelectorAll('input[name="buja"]:checked').length:m.buja.length],['강사 수',model?document.querySelectorAll('input[name="gangsa"]:checked').length:m.gangsa.length],['경고 수',issueCounts.warnings],['오류 수',issueCounts.errors]];
  $('allocation-stats').innerHTML=items.map(([label,value])=>`<div class="stat"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('');
}
function filterTeachers(){
  const search=$('buja-search').value.trim().toLocaleLowerCase();let count=0;
  for(const label of $('buja').querySelectorAll('label')){label.hidden=!label.textContent.toLocaleLowerCase().includes(search);if(!label.hidden)count++;}$('buja-empty').hidden=count>0;
}
function presetSummary(){
  const times=timeIds.map(k=>Number($(k).value));$('preset').value=Object.keys(presets).find(k=>presets[k].every((n,i)=>n===times[i]))??'custom';
  $('preset-summary').textContent=`0단계 ${times[0]}초 → 1단계 ${times[1]}초 → 2단계 ${times[2]}초 → 2.5단계 ${times[3]}초`;
}
function sharedSettings({options,limits}=readRunSettings(document)){
  return {options,limits};
}
const hasChanges=value=>JSON.stringify(sharedSettings(value))!==settingsBaseline;
function settingsStatus(value,error=settingsError){
  const changed=hasChanges(value);
  $('server-status').textContent=[changed?'저장 안 된 변경 있음':'',error].filter(Boolean).join(' · ')||serverStatus;
  return changed;
}
function rememberServer(record){
  settingsError='';
  settingsRevision=record?.revision??0;
  settingsBaseline=JSON.stringify(sharedSettings());
  serverStatus=record?'서버 저장 '+new Date(record.savedAt).toLocaleString('sv-SE').slice(5,16):'서버에 저장된 설정 없음';
}
function applyServer(record){
  const {options,limits}=record.settings;
  const checked=validateModel(model,options,limits);
  if(checked.errors.length)throw Error('서버 설정이 현재 배당과 맞지 않습니다. '+checked.errors[0]);
  apply(checked.options);
  limits.forEach((n,i)=>$('limit'+(i+1)).value=n);
  presetSummary();
}
function conflictChoice(){
  const dialog=$('settings-conflict');
  dialog.returnValue='cancel';
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true});
    dialog.showModal();
  });
}
async function syncSettings(save){
  const id=loadId,term=model.source.term;
  let synced=false;
  loading=true;update();
  $('server-status').textContent=save?'저장 중…':'불러오는 중…';
  try{
    const settings=sharedSettings();
    if(save){
      const {errors}=validateModel(model,settings.options,settings.limits);
      if(errors.length)throw Error(errors[0]);
    }
    let expectedRevision=settingsRevision;
    while(id===loadId){
      if(save){
        try{
          const record=await TTApi.request('saveSolverSettings',{term,settings,expectedRevision});
          if(id!==loadId)return;
          rememberServer(record);
          break;
        }catch(error){
          if(error.code!=='SETTINGS_CHANGED'||id!==loadId)throw error;
        }
      }
      const latest=await TTApi.request('solverSettings',{term});
      if(id!==loadId)return;
      if(loggingOut){settingsStatus(settings);return;}
      if(!latest)throw Error('서버에 저장된 설정 없음');
      if(save){
        const choice=await conflictChoice();
        if(id!==loadId)return;
        if(choice==='cancel'){settingsStatus(settings);return;}
        if(choice==='overwrite'){expectedRevision=latest.revision;continue;}
      }
      applyServer(latest);
      rememberServer(latest);
      checkSettings();
      break;
    }
    synced=true;
  }catch(error){
    if(id!==loadId)return;
    if(error.code==='AUTH_REQUIRED'){
      loading=false;persist();
      showLogin('관리자 로그인이 필요합니다.');
      return;
    }
    settingsStatus(undefined,error.message);
  }finally{
    if(id===loadId){loading=false;if(synced)persist();update();}
  }
}
$('save-settings').onclick=()=>syncSettings(true);
$('load-settings').onclick=()=>syncSettings(false);
function persist(){
  if(!model||loading)return;
  const pending={
    fixed:fixedRows(document).filter(row=>!row.grade||!row.subject),
    teachers:teacherRowsInSettings(document).filter(row=>!row.teacher).map(row=>row.cells),
  };
  const value={...readRunSettings(document),pending};
  value.changed=settingsStatus(value);
  value.revision=settingsRevision;
  drafts.set(model.source.term,value);
  try{sessionStorage.setItem('timetable.solver.settings:'+model.source.term,JSON.stringify(value));$('draft-status').textContent='설정을 이 탭에 보관했습니다.';}
  catch{$('draft-status').textContent='설정은 메모리에만 유지됩니다. 새로고침하면 사라질 수 있습니다.';}
}
function restorePendingRows(pending){
  const calendar=cellValues($('calendar'));
  const cellsInCalendar=cells=>Array.isArray(cells)?cells.filter(c=>Array.isArray(c)&&c.length===2&&hasCell(calendar,...c)):[];
  for(const row of Array.isArray(pending?.fixed)?pending.fixed:[]){
    const grade=model.bans.some(r=>r.grade===row?.grade)?row.grade:'';
    $('fixedPlacements').insertAdjacentHTML('beforeend',fixedRow({grade,cells:cellsInCalendar(row?.cells)},calendar));
  }
  for(const cells of Array.isArray(pending?.teachers)?pending.teachers:[]){
    $('teacherAvailability').insertAdjacentHTML('beforeend',teacherRow('',cellsInCalendar(cells),calendar));
  }
  updateTeacherChoices();
}
function restoreDraft(hasServerSettings){
  let draft=drafts.get(model.source.term);
  try{draft??=JSON.parse(sessionStorage.getItem('timetable.solver.settings:'+model.source.term));}catch{}
  if(draft?.options&&typeof draft.options==='object'&&!Array.isArray(draft.options)){
    const validTime=n=>typeof n==='number'&&n>=0&&n<=86400;
    const [defaultStart,...defaultLimits]=presets.normal,defaultWorkers=formNumber($('workers'));
    const startLimit=validTime(draft.options.startLimit)?draft.options.startLimit:defaultStart;
    const limits=defaultLimits.map((n,i)=>validTime(draft.limits?.[i])?draft.limits[i]:n);
    const workers=Number.isInteger(draft.workers)&&draft.workers>=1&&draft.workers<=32?draft.workers:defaultWorkers;
    $('workers').value=workers;
    if(hasServerSettings&&draft.changed===false){
      restorePendingRows(draft.pending);
      return;
    }
    const checked=validateModel(model,{...draft.options,startLimit},limits,{draft:true});
    if(!checked.errors.length){
      apply(checked.options);
      limits.forEach((n,i)=>$('limit'+(i+1)).value=n);
      $('draft-status').textContent='보관한 설정을 복원했습니다.';
      if(startLimit!==draft.options.startLimit||workers!==draft.workers||limits.some((n,i)=>n!==draft.limits?.[i])){
        $('draft-status').textContent+=' 잘못된 고급 입력은 기본값으로 바꿨습니다.';
      }
    }else $('draft-status').textContent='이전 초안이 현재 배당과 달라 복원하지 못했습니다.';
    restorePendingRows(draft.pending);
    if(!checked.errors.length)return draft;
  }
}
function warmSummary(){
  if(!warm){$('warm-summary').innerHTML='시작점이 없으면 수십 분 이상 걸릴 수 있습니다. 처음부터 계산할 때는 <a href="https://github.com/cosmicjh/course-allocation/tree/main/timetable-solver" target="_blank" rel="noopener">로컬 솔버</a>도 사용할 수 있습니다.';return;}
  const current=new Set([...model.blocks,...model.bans].map(r=>r.rowId)),old=new Set([...(warm.SEC_PLACE??[]),...(warm.BAN_PLACE??[])].map(r=>r?.rowId).filter(r=>typeof r==='string'));
  const matched=[...old].filter(r=>current.has(r)).length;
  $('warm-summary').textContent=`학기 ${warm.source?.term??'정보 없음'} · 현재 학기 ${model.source.term} · rowId 대응 ${matched}/${old.size} (${old.size?Math.round(100*matched/old.size):0}%) · 0단계는 생략합니다.`;
}
async function load(){
  if(loggingOut)return;
  resetExecution();
  persist();
  const id=++loadId;loading=true;model=null;result=null;saved=null;warm=null;++fileId;fileReading=false;
  $('server-status').textContent='';$('draft-status').textContent='';
  summaryModel=null;$('allocation-stats').replaceChildren();renderDiagnosis([]);
  $('result-section').hidden=true;$('warm-file').value='';$('warm-run').value='';$('validation').textContent='확정 배당을 읽고 있습니다.';$('issues').replaceChildren();
  const platform=$('solver-platform-term');platform.hidden=true;update();
  try{
    const [admin,workspace]=await Promise.all([TTApi.request('adminBootstrap',{workspaceOnly:true}),TTApi.request('courseWorkspace',{role:'admin',path:'/workspace',method:'GET',data:{all:true}})]);
    if(id!==loadId)return;
    const {global,parts,revisions}=workspace,term=global.school.year+'-'+global.school.semester;
    const byId=new Map(parts.map(p=>[p.department.id,p])),ordered=global.departmentIds.map(key=>byId.get(key));
    if(ordered.some(p=>!p))throw Error('전체 교과군을 불러오지 못했습니다. 배당 다시 읽기를 눌러 주세요.');
    const source={school:global.school,departments:ordered.map(p=>p.department),departmentRevisions:revisions};
    for(const k of ['teachers','courses','groups','assignments','unmapped'])source[k]=ordered.flatMap(p=>p[k]);
    const exported=exportSolverModel(source,{exportedAt:new Date().toISOString()});
    summaryModel=exported.model;exportIssues=exported;issueCounts={errors:exported.errors.length,warnings:exported.warnings.length};
    $('issue-summary').textContent=`오류 ${issueCounts.errors}건 · 경고 ${issueCounts.warnings}건 보기`;
    $('issues').innerHTML=[...exported.errors,...exported.warnings].map(e=>`<li>${esc(e)}</li>`).join('');
    $('validation').textContent=exported.errors.length?`${term} · 오류 ${exported.errors.length}건 · 배당표를 수정한 뒤 다시 읽으세요.`:`${term} · 점검 통과`;
    platform.textContent='통합시간표 '+admin.store.term;
    platform.hidden=term===admin.store.term;
    renderStats();
    if(exported.errors.length)return;
    model=exported.model;
    timeIds.forEach((k,i)=>$(k).value=presets.normal[i]);
    $('workers').value=Math.min(navigator.deviceMemory<8?4:8,navigator.hardwareConcurrency||4);
    $('server-status').textContent='불러오는 중…';
    let record=null;
    const defaults={...DEFAULT_OPTIONS,...model.options,buja:model.buja,gangsa:model.gangsa};
    try{
      record=await TTApi.request('solverSettings',{term:model.source.term});
      if(id!==loadId)return;
      if(record)applyServer(record);else apply(defaults);
      rememberServer(record);
    }catch(error){
      if(id!==loadId)return;
      if(error.code==='AUTH_REQUIRED')throw error;
      apply(defaults);
      settingsRevision=record?.revision??0;
      settingsError=error.message;
    }
    const draft=restoreDraft(!!record);
    if(settingsError){
      // Without a usable server copy, matching the defaults cannot clear a dirty draft.
      settingsBaseline=draft&&draft.changed!==false?null:JSON.stringify(sharedSettings());
    }
    // Keep the revision the draft was based on, even if another admin has saved since.
    if(Number.isSafeInteger(draft?.revision)&&(settingsError||record&&hasChanges()))settingsRevision=draft.revision;
    presetSummary();settingsStatus();checkSettings();update();
    try{
      const previous=await storedResult(term);
      if(id!==loadId)return;
      saved=previous;
      if(saved){validateWarmStart(saved);warm=saved;$('warm-run').value='saved';}
    }catch{
      if(id!==loadId)return;
      saved=null;message('이 브라우저의 이전 결과를 읽지 못했습니다. result.json을 선택할 수 있습니다.');
    }
    warmSummary();
  }catch(error){
    if(id!==loadId)return;
    $('validation').textContent=error.message;
    if(error.code==='AUTH_REQUIRED')showLogin('관리자 로그인이 필요합니다.');
  }finally{if(id===loadId){loading=false;update();}}
}
function showLogin(text){++loadId;++fileId;$('settings-conflict').close();loading=false;fileReading=false;model=null;result=null;saved=null;warm=null;resetExecution();$('workspace').hidden=true;$('login').hidden=false;$('logout').hidden=true;$('auth-message').textContent=text;update();}
async function open(){
  try{await TTApi.request('adminBootstrap',{workspaceOnly:true});$('login').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;$('auth-message').textContent=crossOriginIsolated?'':'계산에 필요한 보안 헤더가 없습니다. Worker 도메인에서 이 페이지를 열어 주세요.';await load();}
  catch(error){showLogin(error.code==='AUTH_REQUIRED'?'관리자 로그인이 필요합니다.':error.message);}
}
$('login').onsubmit=async event=>{
  event.preventDefault();const button=$('login').querySelector('button');button.disabled=true;
  try{await TTApi.request('login',{role:'admin',password:$('password').value,initialize:true});$('password').value='';await open();}
  catch(error){$('auth-message').textContent=error.message;}finally{button.disabled=false;}
};
$('logout').onclick=async()=>{
  if(loggingOut)return;
  loggingOut=true;resetExecution();update();
  try{await TTApi.request('logout',{role:'admin'});showLogin('로그아웃했습니다.');}
  catch(e){message(e.message);}
  finally{loggingOut=false;update();}
};
$('reload').onclick=load;
buildSettingsPanels();
$('buja-search').oninput=filterTeachers;
$('preset').onchange=()=>{if(presets[$('preset').value])timeIds.forEach((k,i)=>$(k).value=presets[$('preset').value][i]);presetSummary();checkSettings();update();persist();};
$('form').addEventListener('input',event=>{
  if(event.target.id==='cause-seconds')return;
  if(timeIds.includes(event.target.id))presetSummary();
  if(event.target.closest('#advanced')){checkSettings();update();}
  if(event.target.closest('#settings-panels'))return;
  if(event.target.id!=='buja-search'&&event.target.type!=='file')persist();
});
$('form').addEventListener('change',event=>{
  const target=event.target;
  if(target.id==='cause-seconds')return;
  if(target.closest('[data-calendar-grid]'))syncCalendar();
  if(target.closest('#splitSubjects'))$('splitSubjects').removeAttribute('data-inherited');
  if(target.matches('[data-fixed-grade]')){
    const subject=target.closest('[data-fixed]').querySelector('[data-fixed-subject]');
    subject.innerHTML=selectOptions(banSubjects(target.value),'','과목 선택');
    subject.toggleAttribute('data-unavailable',!target.value);
  }
  if(target.matches('[data-availability-teacher]')){
    if(!target.value)for(const select of target.closest('[data-teacher-row]').querySelectorAll('[data-day-hours]'))select.value='';
    updateTeacherChoices();
  }
  if(target.matches('[data-cell]'))updateDayButtons();
  if(target.name==='gangsa')gangsaDays(readControlOptions(document));
  if(target.type!=='file'&&target.closest('#settings-panels')){
    settingsSummaries();checkSettings();update();
  }
  if(target.type!=='file')persist();
});
$('form').addEventListener('click',event=>{
  const add=event.target.closest('[data-add]'),remove=event.target.closest('[data-remove]'),toggleDay=event.target.closest('[data-toggle-day]');
  if(toggleDay){
    const cells=dayCells(toggleDay),checked=!cells.every(input=>input.checked);
    for(const input of cells)input.checked=checked;
  }else if(add){
    const target={pair:'pairAllowList',dependent:'dependents',nonOverlap:'nonOverlapGroups',block:'blockTimeBan',teacher:'teacherAvailability',fixed:'fixedPlacements'}[add.dataset.add];
    $(target).insertAdjacentHTML('beforeend',({pair:pairRow,dependent:dependentRow,nonOverlap:nonOverlapRow,block:blockRow,teacher:teacherRow,fixed:fixedRow})[add.dataset.add]());
    $(target).lastElementChild.querySelector('select').focus();
  }else if(remove){
    const row=remove.closest('[data-pair],[data-dependent],[data-non-overlap],[data-block],[data-teacher-row],[data-fixed]'),list=row.parentElement;
    row.remove();list.nextElementSibling.focus();
  }else return;
  updateTeacherChoices();settingsSummaries();checkSettings();update();persist();
});
$('warm-run').onchange=()=>{++fileId;fileReading=false;$('warm-file').value='';warm=$('warm-run').value==='saved'?saved:null;warmSummary();update();};
$('warm-clear').onclick=()=>{++fileId;fileReading=false;warm=null;$('warm-run').value='';$('warm-file').value='';warmSummary();update();};
$('warm-file').onchange=async()=>{
  const file=$('warm-file').files[0],id=++fileId;warm=null;$('warm-run').value='';fileReading=!!file;update();
  try{if(file){if(file.size>32*1024*1024)throw Error('시작점 파일은 32MB 이하로 선택하세요.');const value=JSON.parse(await file.text());validateWarmStart(value);if(id===fileId)warm=value;}}
  catch(e){if(id===fileId)message(e.message);}finally{if(id===fileId){fileReading=false;warmSummary();update();}}
};
$('settings').onchange=async()=>{
  const file=$('settings').files[0];if(!file)return;const id=loadId;fileReading=true;update();
  try{
    if(file.size>1024*1024)throw Error('설정 파일은 1MB 이하로 선택하세요.');
    const value=JSON.parse(await file.text());if(value._type!=='고교학점제_설정'||value._version!==1||!value.timetable)throw Error('고교학점제_설정 버전 1 JSON을 선택하세요.');
    if(id!==loadId)return;const s=value.timetable,current=resultParameters(model,readControlOptions(document));
    const imported={...current,...s,weights:{...current.weights,...Object.fromEntries(Object.entries(s.weights??{}).map(([k,v])=>[k,Number(v)]))},...(s.pairAllow?{pairAllowList:s.pairAllow}:{}),...(s.bujaList?{buja:s.bujaList}:{}),...(s.gangsaList?{gangsa:s.gangsaList}:{}),...(s.gangsaDayCount?{gangsaDayCount:Object.fromEntries(Object.entries(s.gangsaDayCount).filter(([,n])=>Number(n)>0).map(([t,n])=>[t,Number(n)]))}:{})};
    const limits=s.limits??[1,2,3].map(i=>Number($('limit'+i).value)),checked=validateModel(model,imported,limits);
    if(checked.errors.length)throw Error(checked.errors.join(' · '));
    apply(checked.options);limits.forEach((n,i)=>$('limit'+(i+1)).value=n);checkSettings();presetSummary();persist();message('설정을 불러왔습니다.');
  }catch(e){message(e.message);}finally{fileReading=false;update();}
};
function stages(items){
  $('stages').innerHTML='<div class="table-wrap"><table><thead><tr><th>단계</th><th>상태</th><th>목적값</th><th>소요 초</th><th>채택</th></tr></thead><tbody>'+items.map(s=>`<tr><td>${esc(s.stage)}</td><td>${esc(s.status)}</td><td>${esc(s.objective??'—')}</td><td>${Number(s.wall_time).toFixed(2)}</td><td>${s.adopted?'채택':''}</td></tr>`).join('')+'</tbody></table></div>';
}
function clock(){if(worker&&!findingCause)$('progress').textContent=`${stage} · 전체 ${Math.floor((performance.now()-began)/1000)}초 · 단계 ${Math.floor((performance.now()-stageBegan)/1000)}초`;}
setInterval(clock,1000);
async function lock(){
  const active=worker;
  try{if('wakeLock' in navigator){const requested=await navigator.wakeLock.request('screen');if(worker===active)wake=requested;else await requested.release();}}
  catch{/* The calculation works without a wake lock. */}
}
document.addEventListener('visibilitychange',()=>{if(worker&&!document.hidden)lock();});
function startWorker(onMessage,onError){
  const active=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
  worker=active;
  active.onmessage=({data})=>{if(worker===active)return onMessage(data);};
  active.onerror=()=>{if(worker===active)onError();};
  return active;
}
function discardWorker(){
  const active=worker;
  worker=null;findingCause=false;active?.terminate();wake?.release().catch(()=>{});wake=null;$('keep-open').hidden=true;
}
function resetExecution(){
  discardWorker();clearCause();
  message('');$('progress').textContent='대기 중';$('stages').replaceChildren();
}
function stop(text){
  const restoreFocus=findingCause&&document.activeElement===$('cancel');
  if(!findingCause)message(text);
  discardWorker();$('progress').textContent=text;update();
  if(restoreFocus)$('cause-find').focus();
}
function renderCauses({kind,causes,unknown,timeouts}){
  const heading={
    required:'필수 규칙만으로도 해가 없습니다(배당·블록 구성 확인).',
    single:'단독으로 해가 없는 규칙',
    combination:unknown?'해가 없는 규칙 조합 후보':'해가 없는 규칙 조합',
    undetermined:'원인을 판정하지 못했습니다.',
  }[kind];
  const advice={
    leadFridayFirst:'교사 역할 → 부장 제외 칸에서 제외 칸을 줄이거나 위 교사의 부장 지정을 해제하세요.',
    gangsaDayCount:'교사 역할 → 주당 출근 일수에서 위 강사의 일수를 늘리거나 제한을 해제하세요.',
    teacherAvailability:'교사 역할 → 교사별 배치 가능 칸에서 해당 교사를 확인하세요. 이미 체크한 요일 안에서 칸을 늘리거나, 필요 없는 요일은 전체 해제하세요. 요일별 수업 시간 지정값을 조정하거나 해제하세요.',
    firstLastDays:'교사 근무 규칙 → 1·7교시 일수에서 위 교사에게 적용되는 최소 일수를 줄이거나 최대 일수를 늘리세요.',
    dailyMin:'교사 근무 규칙 → 하루 최소 시수에서 위 교사에게 적용되는 최소 시수를 줄이세요.',
    dailyMax:'교사 근무 규칙 → 하루 최대 시수에서 위 교사에게 적용되는 요일별 상한을 늘리세요.',
    lunchBreak:'교사 근무 규칙 → 점심 보장에서 위 교사의 두 4교시 배치를 허용하려면 규칙을 끄세요.',
    maxRun3:'교사 근무 규칙 → 최대 3연강에서 위 교사의 4연강 이상을 허용하려면 규칙을 끄세요.',
    subjectOncePerDay:'과목·블록 배치 → 같은 과목 하루 1회에서 위 교사의 과목을 하루 2회 허용에 추가하거나 규칙을 끄세요.',
    artSplit:'과목·블록 배치 → 2+1 반수업 과목에서 위 과목의 선택을 해제하세요.'+(causeInput.options.rules?.subjectOncePerDay!==false
      ?' 해제 후 하루 1회 제한에 걸리면 과목·블록 배치 → 하루 2회 허용 과목에 해당 과목을 추가하거나 수업 칸 패널에서 수업 칸을 늘리세요.':''),
    careerFridayFirst:'과목·블록 배치 → 고정 배치에서 위 학년·과목 줄의 칸을 늘리거나 그 줄을 삭제하세요.',
    subjectNonOverlap:'과목·블록 배치 → 과목 시간 겹침 금지에서 묶음의 과목을 줄이거나 묶음을 삭제하세요.',
    dependents:'과목·블록 배치 → 종속 과목에서 위 과목 줄의 따르는 과목을 줄이거나 그 줄을 삭제하세요.',
    blockTimeBan:'과목·블록 배치 → 블록 금지 칸에서 위 블록 줄의 체크 칸을 줄이거나 그 줄을 삭제하세요.',
  };
  $('cause-summary').textContent=heading+` · 판정 불가 ${unknown}건 (시간 초과 ${timeouts}건)`+
    (unknown?' · 일부 확인이 시간 안에 끝나지 않아 목록에 꼭 필요하지 않은 항목이 섞여 있을 수 있습니다. 확인 시간을 늘려 다시 실행할 수 있습니다.':'');
  $('cause-list').innerHTML=causes.map(({rule,name,groups,complete})=>{
    const conflicts=groups?.map((items,i)=>{
      const prefix=groups.length>1||items.length>1?`충돌 ${i+1} · `:'';
      const action=items.length>1?' · 이 중 하나 이상을 조정하세요.':' 설정을 조정하세요.';
      return `<li>${prefix}${items.map(esc).join(', ')}${action}</li>`;
    }).join('');
    const more=complete===false?'<br>충돌이 더 있을 수 있습니다. 조정 후 다시 원인 찾기를 실행하세요.':'';
    const remedy=conflicts?advice[rule]:advice[rule].replace('위 ','해당 ');
    return `<li><strong>${esc(name)}</strong>${conflicts?`<ul>${conflicts}</ul>`:''}<div>${remedy}${more}</div></li>`;
  }).join('');
  $('cause-list').hidden=!causes.length;
  $('cause-results').hidden=false;
  $('cause-summary').focus();
}
$('cause-find').onclick=()=>{
  if(!causeInput||worker||loggingOut||loading||fileReading)return;
  $('cause-results').hidden=true;
  findingCause=true;
  try{
    const active=startWorker(data=>{
      if(data.type==='cause-progress')$('progress').textContent=`${data.progress.check}번째 확인 · ${data.progress.target}`;
      else if(data.type==='cause-result'){renderCauses(data.result);stop('원인 찾기 완료');}
      else if(data.type==='error')stop('원인 찾기 오류 · '+data.message);
    },()=>stop('원인 찾기 워커가 중단되었습니다.'));
    active.postMessage({type:'find-causes',...causeInput,seconds:Number($('cause-seconds').value)});
    $('keep-open').hidden=false;$('progress').textContent='원인 찾기 준비 중';update();$('cancel').focus();lock();
  }catch(error){stop('원인 찾기 오류 · '+error.message);}
};
function renderResult(){
  $('result-section').hidden=false;$('result-status').textContent=`${result.status} · ${result.checker.status}`;
  const scores=result.scores??{};
  $('result').innerHTML=(result.checker.errors.length?'<ul>'+result.checker.errors.map(e=>`<li>${esc(e)}</li>`).join('')+'</ul>':'')+model.teachers.map(t=>`<details><summary>${esc(t)}${Object.hasOwn(scores,t)?' · 불편 '+esc(scores[t]):''}</summary><div class="table-wrap"><table><tbody>${teacherRows(t,result).map((r,i)=>'<tr>'+r.map((v,j)=>`<${i===0||j===0?'th':'td'}>${esc(v)}</${i===0||j===0?'th':'td'}>`).join('')+'</tr>').join('')}</tbody></table></div></details>`).join('');
  stages(result.stages);
}
async function save(){
  const current=result,term=model.source.term;
  try{await storedResult(term,current);if(result!==current)return;saved=current;$('storage-status').textContent='이 브라우저에 저장했습니다.';update();}
  catch{if(result===current)$('storage-status').textContent='저장하지 못했습니다. result.json을 내려받아 보관하세요.';}
}
$('form').onsubmit=event=>{
  event.preventDefault();if(!model||worker||loading||fileReading||loggingOut)return;
  try{
    if(!crossOriginIsolated)throw Error('Worker 도메인에서 계산 페이지를 열어 주세요.');
    const {options:o,limits,workers}=readRunSettings(document),checked=validateModel(model,o,limits);
    if(checked.errors.length)throw Error(checked.errors.join('\n'));
    if(!Number.isInteger(workers)||workers<1||workers>32)throw Error('워커 수는 1~32 정수로 입력하세요.');
    if(warm)validateWarmStart(warm);
    const blockBanRows=blockBanRowsInSettings(document);
    const warnings=diagnoseModel(checked.model,checked.options);renderDiagnosis(warnings);
    result=null;clearCause();$('result-section').hidden=true;$('storage-status').textContent='';$('stages').replaceChildren();
    began=stageBegan=performance.now();stage='엔진 준비';
    const active=startWorker(async data=>{
      if(data.type==='progress'){const p=data.progress;if(p.type==='stage-start'){stage=p.stage+'단계';stageBegan=performance.now();}stages(p.stages);clock();}
      else if(data.type==='error')stop(`계산 오류: ${data.message} · 메모리가 부족하면 워커 수를 줄여 다시 실행하세요.`);
      else if(data.type==='result'){
        result=data.result;
        if(result.BAN_PLACE){result.checker=checkTimetable(checked.model,result,checked.options);if(!result.checker.ok)result.status='검증 실패';}
        result.source=model.source;stop(`계산 완료 · ${result.status}`);
        if(result.BAN_PLACE){renderResult();await save();}
        else{
          stages(result.stages);
          const parts=[result.status,...(result.errors??[])];
          if(result.status==='INFEASIBLE'){
            causeInput={model:checked.model,options:checked.options,blockBanRows,workers,warnings};update();
            if(warnings.length)parts.push(`진단 경고 ${warnings.length}건. 1단계 배당 점검의 진단 경고 목록을 확인하세요.`);
          }
          message(parts.join(' · '));
        }
      }
    },()=>stop('계산 워커가 중단되었습니다. 메모리가 부족하면 워커 수를 줄여 다시 실행하세요.'));
    active.postMessage({model,options:o,limits,workers,warmStart:warm});$('keep-open').hidden=false;message('계산 중');update();clock();lock();
  }catch(e){stop(e.message);}
};
$('cancel').onclick=()=>stop(findingCause?'원인 찾기를 취소했습니다.':'계산을 취소했습니다.');
$('save').onclick=save;
function download(data,type,filename){
  const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');
  a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('json').onclick=()=>download(JSON.stringify(result,null,2),'application/json','result.json');
$('excel').onclick=()=>{
  try{download(makeWorkbook(model,result),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','result.xlsx');}
  catch(e){message(e.message);}
};
window.addEventListener('beforeunload',event=>{if(worker){event.preventDefault();event.returnValue='';}});
$('workers').value=Math.min(navigator.deviceMemory<8?4:8,navigator.hardwareConcurrency||4);
update();await open();
}
if(typeof document!=='undefined')await start();
