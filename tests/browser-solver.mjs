import {chromiumChannel,disableFullscreen,resizeViewport} from './browser-viewport.mjs';
import assert from 'node:assert/strict';
import {writeSync} from 'node:fs';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {harness} from './harness.mjs';
import {backup} from './fixture.mjs';
import * as C from '../modules/allocation/shared/domain.js';
import * as S from '../modules/allocation/shared/state.js';
import {checkTimetable} from '../modules/allocation/shared/timetable-checker.js';
import {exportSolverModel} from '../modules/allocation/shared/timetable-model.js';

let stage;
function startStage(name){
  stage=name;
  console.log('[browser-solver]',stage);
}
const timeout=setTimeout(()=>{
  writeSync(2,`[browser-solver] Timeout during ${stage}\n`);
  process.exit(1);
},3*60_000);

startStage('build and fixture setup');
await import('../scripts/build.mjs');
const {workbookData}=await import('../dist/solver/excel.js');

const h=await harness({course:true,staticAssets:true});let browser;
try{
  const admin=await h.login();assert((await h.mutation('restore',{backup:backup()},admin.cookie)).ok);
  const source={schemaVersion:1,uiVersion:3,school:{name:'가상학교',year:2027,semester:1,grades:[1,2,3].map(grade=>({grade,classCount:grade===3?1:0,movingCount:1}))},departments:[{id:'test',name:'가상교과군',status:'draft'}],teachers:[],courses:[],groups:[],assignments:[],unmapped:[],history:[],departmentRevisions:{test:7}};
  const teacher=C.addTeacher(source,'test','가상강사');
  const course=C.addCourse(source,{deptId:'test',name:'가상과목',grade:3,baseHours:31});
  const group=C.addGroup(source,course.id,'3-1','homeroom',31);C.setAssignment(source,group.slots[0].id,teacher.id,31);
  C.changeStatus(source,'test','submitted');C.changeStatus(source,'test','locked');
  await h.sql('DELETE FROM ca_sheets');
  await h.sql('UPDATE ca_workspace SET payload=? WHERE id=1',JSON.stringify(S.globalPart(source)));
  await h.sql('INSERT INTO ca_sheets(id,payload,revision) VALUES(?,?,?)','test',JSON.stringify(S.departmentPart(source,'test')),7);
  const model=exportSolverModel(source).model,base=await h.listen();
  const redirect=await fetch(base+'/solver.html',{redirect:'manual'});assert.equal(redirect.status,307);assert.equal(new URL(redirect.headers.get('location'),base).pathname,'/solver');
  for(const path of ['/solver','/solver.html','/solver/settings.css','/solver/xlsx.js','/solver/worker.js','/solver/lib/wasm/cp_sat_runtime.wasm','/solver/lib/wasm/cp_sat_runtime_asyncify.wasm']){
    const r=await fetch(base+path);assert(r.ok,path);assert.equal(r.headers.get('cross-origin-opener-policy'),'same-origin');assert.equal(r.headers.get('cross-origin-embedder-policy'),'require-corp');
  }
  for(const path of ['/','/admin','/admin.html','/teacher.html','/assets/app.js']){
    const r=await fetch(base+path);assert(r.ok);assert.equal(r.headers.get('cross-origin-opener-policy'),null);assert.equal(r.headers.get('cross-origin-embedder-policy'),null);
  }
  startStage('browser launch and admin login');
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[],requests=[],wasmRequests=[];
  await disableFullscreen(page);
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().includes('/api/'))requests.push(new URL(r.url()).pathname);if(r.url().endsWith('.wasm'))wasmRequests.push(r.url());});
  await page.goto(base+'/solver.html');assert.equal(new URL(page.url()).pathname,'/solver');assert.equal(await page.evaluate(()=>crossOriginIsolated),true);
  await page.locator('#login:visible').waitFor();await page.locator('#password').fill('1234');await page.locator('#login button').click();
  await page.locator('#run:enabled').waitFor();assert.equal(await page.locator('#validation').innerText(),'2027-1 · 점검 통과');
  const diagnosis=page.locator('#diagnosis-details'),runDiagnosis=page.locator('#run-diagnosis');
  const causeControls=page.locator('#cause-controls'),causeResults=page.locator('#cause-results');
  assert(await causeControls.isHidden());
  assert(await diagnosis.isHidden());
  assert(await page.getByText('통합시간표 2026-2',{exact:true}).isVisible());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.match(await page.locator('#warm-summary').innerText(),/수십 분/);
  const allocationStats=page.locator('#allocation-stats .stat');
  const coupledCount=allocationStats.filter({hasText:'2+1 결합'}).locator('strong');
  assert.equal(await page.locator('textarea').count(),0);assert.equal(await allocationStats.count(),11);
  assert.equal(await coupledCount.innerText(),'0개');
  assert.equal(await page.locator('#preset').inputValue(),'normal');
  startStage('server settings and conflicts');
  const defaultWorkers=await page.locator('#workers').inputValue();
  const saveSettings=page.locator('#save-settings'),loadSettings=page.locator('#load-settings');
  const serverStatus=page.locator('#server-status'),preset=page.locator('#preset'),conflict=page.locator('#settings-conflict');
  const readSettings=async()=>(await h.api('solverSettings',{term:model.source.term},admin.cookie)).data;
  const changeServer=async settings=>{
    const {revision}=await readSettings();
    const r=await h.api('saveSolverSettings',{term:model.source.term,expectedRevision:revision,settings},admin.cookie);
    assert.equal(r.status,200);
  };
  const reopen=async()=>{
    await page.reload();await page.locator('#run:enabled').waitFor();
  };
  assert.equal(await serverStatus.innerText(),'서버에 저장된 설정 없음');
  await preset.selectOption('fast');
  assert.equal(await serverStatus.innerText(),'저장 안 된 변경 있음');
  await saveSettings.click();await page.locator('#save-settings:enabled').waitFor();
  assert.match(await serverStatus.innerText(),/^서버 저장 /);
  const fast=(await readSettings()).settings;
  assert.deepEqual(fast.limits,[120,60,30]);assert(!Object.hasOwn(fast,'workers'));
  await page.evaluate(()=>sessionStorage.removeItem('timetable.solver.settings:2027-1'));
  await reopen();
  assert.equal(await preset.inputValue(),'fast');
  await page.locator('#advanced summary').click();
  await page.locator('#workers').fill('2');
  assert.match(await serverStatus.innerText(),/^서버 저장 /);
  await preset.selectOption('normal');
  await loadSettings.click();await page.locator('#load-settings:enabled').waitFor();
  assert.equal(await preset.inputValue(),'fast');assert.equal(await page.locator('#workers').inputValue(),'2');
  await page.locator('#workers').fill(defaultWorkers);
  await preset.selectOption('normal');
  // An unsaved draft equal to the defaults must survive failed and incompatible reads.
  const draftSettings=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('timetable.solver.settings:2027-1')));
  const originalDraft=await draftSettings();
  assert.equal(originalDraft.changed,true);assert.equal(originalDraft.revision,1);
  await page.route('**/api/solverSettings',route=>route.fulfill({status:503,json:{ok:false,error:'설정 조회 실패'}}),{times:1});
  await reopen();
  assert.match(await serverStatus.innerText(),/저장 안 된 변경 있음.*설정 조회 실패/);
  await changeServer({...fast,options:{...fast.options,buja:['없는교사']}});
  await page.locator('#reload').click();await page.locator('#run:enabled').waitFor();
  assert.deepEqual(await draftSettings(),originalDraft);
  assert.match(await serverStatus.innerText(),/저장 안 된 변경 있음.*현재 배당과 맞지 않습니다/);
  await changeServer({...fast,limits:[3600,1200,300]});
  await page.locator('#reload').click();await page.locator('#run:enabled').waitFor();
  assert.deepEqual(await draftSettings(),originalDraft);

  // Expire the actual admin cookie before saving and restore the draft on login.
  await page.context().clearCookies();
  await saveSettings.click();await page.locator('#login:visible').waitFor();
  assert(await page.locator('#workspace').isHidden());assert(await conflict.isHidden());
  assert.deepEqual(await draftSettings(),originalDraft);
  await page.locator('#password').fill('1234');await page.locator('#login button').click();
  await page.locator('#run:enabled').waitFor();
  assert.equal(await preset.inputValue(),'normal');
  assert.equal(await serverStatus.innerText(),'저장 안 된 변경 있음');
  await resizeViewport(page,{width:390,height:844});
  await saveSettings.click();await conflict.waitFor();
  assert(await saveSettings.isDisabled()&&await loadSettings.isDisabled());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert(await conflict.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await conflict.getByText('서버 설정 불러오기').click();await page.locator('#load-settings:enabled').waitFor();
  assert.equal(await preset.inputValue(),'thorough');
  await changeServer(fast);
  await preset.selectOption('normal');
  await saveSettings.click();await conflict.getByText('덮어쓰기').click();await page.locator('#save-settings:enabled').waitFor();
  assert.deepEqual((await readSettings()).settings.limits,[1800,600,120]);
  assert.match(await serverStatus.innerText(),/^서버 저장 /);
  await changeServer({...fast,options:{...fast.options,buja:['없는교사']}});
  await reopen();
  assert.equal(await preset.inputValue(),'normal');
  assert.match(await serverStatus.innerText(),/현재 배당과 맞지 않습니다/);
  await saveSettings.click();await page.locator('#save-settings:enabled').waitFor();
  assert.match(await serverStatus.innerText(),/^서버 저장 /);
  await resizeViewport(page,{width:1440,height:960});
  startStage('rule controls and settings import');
  const panels=page.locator('#settings-panels > details'),roles=panels.locator('summary').filter({hasText:'교사 역할'});
  assert.equal(await panels.count(),6);assert.equal(await panels.locator('select[data-policy-rule]').count(),13);
  assert.equal(await page.locator('#settings-panels > details[open]').count(),0);
  assert.deepEqual(await panels.locator('.settings-summary').allTextContents().then(s=>s.slice(0,5)),
    ['31칸','6개 항상 적용','부장 0명 · 강사 1명','5개 중 5개 사용','6개 중 6개 사용']);
  const required=panels.locator('summary').filter({hasText:'필수 규칙'});
  await required.click();
  assert(await panels.getByText('2+1 결합 분반 시간 분리',{exact:true}).isVisible());
  await required.click();
  assert.match(await page.locator('#summary-weights').innerText(),/하루 5시간 이상 약함 \(1\)/);
  await page.locator('#summary-weights').click();
  assert.equal(await page.locator('#over4-help').innerText(),'5시간 이상인 날 수 1·2·3·4·5일에 1·2·4·8·16점입니다.');
  await page.locator('#summary-weights').click();
  await roles.focus();await page.keyboard.press('Enter');await page.locator('#buja-search').fill('가상');
  await page.locator('input[name="buja"]').check();
  assert.equal(await page.locator('#summary-roles').innerText(),'부장 1명 · 강사 1명');
  const leadRule=page.getByLabel('부장 제외 칸',{exact:true});
  assert.equal(await leadRule.inputValue(),'true');await leadRule.selectOption({label:'사용 안 함'});
  await page.locator('#summary-calendar').click();
  const calendar=page.locator('#calendar'),leadCells=page.locator('#leadExclusion');
  assert.equal(await calendar.locator('input').count(),35);
  await leadCells.getByLabel('부장 제외 칸 수 4교시',{exact:true}).check();
  await calendar.getByLabel('수업 칸 수 4교시',{exact:true}).uncheck();
  assert.equal(await page.locator('#summary-calendar').innerText(),'30칸');
  assert.match(await page.locator('#calendar-status').innerText(),/1칸의 체크를 해제/);
  assert.equal(await leadCells.getByLabel('부장 제외 칸 수 4교시',{exact:true}).isChecked(),false);
  assert.equal(await leadCells.getByLabel('부장 제외 칸 수 4교시',{exact:true}).isDisabled(),true);
  assert.equal(await page.locator('#run').isDisabled(),true);
  assert.match(await page.locator('#issues').innerText(),/주간 합 31, 30이어야/);
  await calendar.getByLabel('수업 칸 월 1교시',{exact:true}).check();
  await page.locator('#summary-work').click();
  assert.match(await page.locator('[data-settings-panel="work"] > .settings-body > .hint').innerText(),
    /배치 가능 칸이 적용된 교사는 하루 최소 시수와 1·7교시 일수에서 제외/);
  await page.getByLabel('1교시 최소',{exact:true}).selectOption('1');
  await page.getByLabel('수 최대',{exact:true}).selectOption('4');
  await page.locator('button[data-add="teacher"]').click();
  await page.locator('[data-availability-teacher]').selectOption('가상강사');
  assert.match(await page.locator('#issues').innerText(),/배치 가능 칸이 수업 칸 안에 없습니다/);
  assert.equal(await page.locator('#run').isDisabled(),true);
  await page.getByRole('button',{name:'교사 배치 가능 칸 삭제'}).click();
  await page.locator('#summary-placement').click();
  await page.locator('button[data-add="fixed"]').click();
  await page.locator('[data-fixed-grade]').selectOption('3');
  await page.locator('[data-fixed-subject]').selectOption('가상과목');
  assert.equal(await page.locator('[data-fixed]').getByLabel('고정 배치 칸 수 4교시').isDisabled(),true);
  assert.match(await page.locator('#issues').innerText(),/고정 배치 칸이 수업 칸 안에 없습니다/);
  await page.getByRole('button',{name:'고정 배치 삭제'}).click();
  const split=page.getByLabel('가상과목 (주 3시간 요건 미충족)',{exact:true});
  await split.check();
  assert.match(await page.locator('#issues').innerText(),/학급·교사별 반수업은 주 3시간이어야/);
  assert.equal(await page.locator('#run').isDisabled(),true);
  await split.uncheck();
  const chosenCells=await calendar.locator('input:checked').evaluateAll(inputs=>inputs.map(el=>el.value.split(',').map(Number)));
  await page.locator('#settings').setInputFiles({name:'settings.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({_type:'고교학점제_설정',_version:1,timetable:{dailyMin:1,nonOverlapGroups:[{scope:'grade',subjects:['가상과목','이전 과목']}],teacherAvailability:{가상강사:chosenCells},fixedPlacements:[{grade:'3',subject:'가상과목',cells:chosenCells}]}}))});
  await page.waitForFunction(()=>document.getElementById('message').textContent==='설정을 불러왔습니다.');
  assert.equal(await page.getByLabel('하루 최소',{exact:true}).inputValue(),'1');
  assert.match(await page.locator('#summary-work').innerText(),/세부값 변경/);
  assert(await page.locator('[data-non-overlap]').getByLabel('이전 과목 (배당 없음)').isChecked());
  await page.getByRole('button',{name:'과목 시간 겹침 금지 묶음 삭제'}).click();
  const teacherRows=page.locator('[data-teacher-row]'),fixedRows=page.locator('[data-fixed]');
  const teacherDays=teacherRows.first(),wednesday=teacherDays.locator('button[data-toggle-day="2"]');
  assert.match(await page.locator('#rule-help-teacherAvailability').innerText(),/강사가 아닌 교사는 체크한 요일마다 1시간 이상 배치됩니다/);
  assert.equal(await teacherDays.getByRole('table',{name:'교사 배치 가능 칸'}).count(),1);
  assert.equal(await teacherDays.locator('caption,fieldset').count(),0);
  assert.equal(await teacherDays.locator('thead th button[data-toggle-day] + select[data-day-hours]').count(),5);
  assert.equal(await teacherDays.getByLabel('수요일 수업 시간').count(),1);
  assert.equal(await wednesday.getAttribute('aria-label'),'수요일 전체 해제');
  await wednesday.press('Enter');
  assert.equal(await teacherDays.locator('[data-cell][value^="2,"]:checked').count(),0);
  assert.equal(await wednesday.getAttribute('aria-label'),'수요일 전체 선택');
  await wednesday.press('Space');
  assert.equal(await teacherDays.locator('[data-cell][value^="2,"]:checked').count(),3);
  assert(await teacherDays.getByLabel('교사 배치 가능 칸 수 4교시',{exact:true}).isDisabled());
  assert.equal(await teacherDays.getByLabel('교사 배치 가능 칸 수 4교시',{exact:true}).isChecked(),false);
  const exactDays=[7,7,3,7,7],dayHours=teacherDays.locator('[data-day-hours]');
  assert.deepEqual(await dayHours.first().locator('option').allTextContents(),['지정 없음','0','1','2','3','4','5','6','7']);
  await dayHours.nth(2).selectOption('4');
  assert.equal(await page.locator('#run').isDisabled(),true);
  assert.match(await page.locator('#issues').innerText(),/수요일: 지정한 수업 시간이 배치 가능한 실시간 수를 초과/);
  for(const [d,n] of exactDays.entries())await dayHours.nth(d).selectOption(String(n));
  await page.locator('button[data-add="teacher"]').click();
  await teacherRows.last().getByLabel('교사 배치 가능 칸 월 1교시',{exact:true}).check();
  await page.locator('button[data-add="fixed"]').click();
  await fixedRows.last().locator('[data-fixed-grade]').selectOption('3');
  await fixedRows.last().getByLabel('고정 배치 칸 목 2교시',{exact:true}).check();
  await page.locator('#advanced summary').click();
  for(const [id,value] of Object.entries({limit1:'20',limit2:'0',limit3:'0',workers:'1'}))await page.locator('#'+id).fill(value);
  for(const [id,bad,good,error] of [
    ['startLimit','-1','0',/0단계 제한 시간/],
    ['limit2','-1','0',/단계 제한 시간/],
    ['workers','0','1',/워커 수/],
  ]){
    const input=page.locator('#'+id);
    await input.fill(bad);
    assert.match(await page.locator('#issues').innerText(),error);
    assert.equal(await page.locator('#run').isDisabled(),true);
    await input.fill(good);
    assert.equal(await page.locator('#run').isEnabled(),true);
  }
  startStage('diagnosis and cause search');
  const instructorDays=page.getByLabel('가상강사 주당 출근 일수');
  await resizeViewport(page,{width:390,height:844});
  await instructorDays.selectOption('1');
  assert.equal(await diagnosis.locator('summary').innerText(),'진단 경고 2건');
  await diagnosis.locator('summary').focus();await page.keyboard.press('Enter');
  const warning=diagnosis.getByRole('listitem').filter({hasText:'실시간 7개'});
  assert.match(await diagnosis.getByRole('listitem').filter({hasText:'출근 5일'}).innerText(),/출근 5일이 상한 1일을 초과/);
  assert(await warning.isVisible());
  assert.match(await warning.innerText(),/가상강사.*주 31시간.*실시간 7개.*출근 가능 일수를 늘리세요/);
  assert.equal(await runDiagnosis.innerText(),'진단 경고 2건 · 해가 없을 수 있습니다');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await mkdir('test-results',{recursive:true});
  await diagnosis.screenshot({path:'test-results/browser-solver-diagnosis.png'});
  assert(await page.locator('#run').isEnabled());
  await page.locator('#run').click();
  await page.waitForFunction(()=>document.getElementById('message').textContent.includes('INFEASIBLE'),{},{timeout:60000});
  assert.match(await page.locator('#message').innerText(),/진단 경고 2건.*1단계 배당 점검/);
  await instructorDays.selectOption('0');
  assert(await diagnosis.isHidden());
  assert.equal(await runDiagnosis.innerText(),'');
  await resizeViewport(page,{width:1440,height:960});
  await leadRule.selectOption('true');
  assert(await diagnosis.isHidden());
  await page.locator('#run').click();
  await causeControls.waitFor({timeout:60000});
  assert.match(await page.locator('#message').innerText(),/INFEASIBLE/);
  assert.equal(await page.getByLabel('확인당 시간').inputValue(),'30');
  await page.getByLabel('확인당 시간').selectOption('10');
  await resizeViewport(page,{width:390,height:844});
  assert.equal(await page.evaluate(()=>{
    const progress=document.getElementById('progress');
    new MutationObserver(()=>{if(progress.textContent.includes('번째 확인'))progress.dataset.causeProgress=progress.textContent;})
      .observe(progress,{childList:true});
    document.getElementById('cause-find').click();
    return ['run','reload','save-settings','load-settings','rule-leadFridayFirst','cause-find','cause-seconds'].every(id=>document.getElementById(id).disabled)
      &&!document.getElementById('cancel').disabled;
  }),true);
  await causeResults.waitFor({timeout:60000});
  assert.equal(await page.evaluate(()=>document.activeElement.id),'cause-summary');
  assert.match(await page.locator('#progress').getAttribute('data-cause-progress'),/\d+번째 확인 · /);
  assert.match(await causeResults.innerText(),/판정 불가 0건[\s\S]*부장 제외 칸[\s\S]*가상강사 설정을 조정하세요\./);
  assert(await causeResults.getByText('교사 역할 → 부장 제외 칸에서 제외 칸을 줄이거나 위 교사의 부장 지정을 해제하세요.',{exact:true}).isVisible());
  assert.doesNotMatch(await causeResults.innerText(),/충돌이 더 있을 수 있습니다/);
  assert.equal(await leadRule.inputValue(),'true');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await causeResults.screenshot({path:'test-results/browser-solver-causes-mobile.png'});
  startStage('stale worker callbacks and logout');
  // Invoke the callbacks directly to reproduce delivery after termination.
  assert.equal(await page.evaluate(()=>{
    const NativeWorker=window.Worker;
    const workers=[];
    window.Worker=class{
      constructor(){workers.push(this);}
      postMessage(){}
      terminate(){this.terminated=true;}
    };
    const find=document.getElementById('cause-find'),cancel=document.getElementById('cancel');
    find.click();cancel.click();
    find.click();window.Worker=NativeWorker;
    window.causeTestWorkers=workers;
    workers[0].onmessage({data:{type:'cause-result',result:{kind:'required',causes:[],unknown:0,timeouts:0}}});
    workers[0].onerror();
    return workers[0].terminated&&!workers[1].terminated&&!cancel.disabled&&document.getElementById('cause-results').hidden;
  }),true);
  const logoutStarted=Promise.withResolvers(),finishLogout=Promise.withResolvers();
  await page.route('**/api/logout',async route=>{logoutStarted.resolve();await finishLogout.promise;await route.continue();},{times:1});
  try{
    await page.locator('#logout').click();await logoutStarted.promise;
    assert.equal(await page.evaluate(()=>{
      document.getElementById('cause-find').onclick();
      return window.causeTestWorkers.length===2&&window.causeTestWorkers[1].terminated
        &&document.getElementById('run').disabled&&document.getElementById('cause-controls').hidden;
    }),true);
  }finally{finishLogout.resolve();}
  await page.locator('#login:visible').waitFor();await page.locator('#password').fill('1234');await page.locator('#login button').click();
  await page.locator('#run:enabled').waitFor();
  assert.equal(await page.evaluate(()=>{
    const stale=window.causeTestWorkers[1];
    stale.onmessage({data:{type:'cause-result',result:{kind:'required',causes:[],unknown:0,timeouts:0}}});
    stale.onerror();
    delete window.causeTestWorkers;
    return document.getElementById('cause-results').hidden&&document.getElementById('progress').textContent==='대기 중';
  }),true);
  startStage('WASM solve and JSON export');
  await leadRule.selectOption('false');
  assert(await causeControls.isHidden());
  assert(await causeResults.isHidden());
  await resizeViewport(page,{width:1440,height:960});
  assert.equal(await page.locator('#run').evaluate(run=>{
    run.click();
    return [...document.querySelectorAll('#form [data-policy-rule],#form input[name="buja"],#calendar input,#dailyMin select,[data-toggle-day],[data-day-hours],#settings,#block-add')].every(control=>control.disabled);
  }),true);
  await page.waitForFunction(()=>document.getElementById('result-status').textContent.includes('검증 통과'),{},{timeout:60000});
  await page.waitForFunction(()=>document.getElementById('storage-status').textContent.includes('저장했습니다'));
  const jsonDownload=page.waitForEvent('download');await page.locator('#json').click();const firstDownload=await jsonDownload;
  const result=JSON.parse(await readFile(await firstDownload.path(),'utf8'));
  assert.equal(result.status,'SUCCESS');assert.equal(result.stages[1].status,'OPTIMAL');assert.equal(checkTimetable(model,result,result.options).ok,true);assert.equal(result.BAN_PLACE.length,31);
  assert.equal(result.options.rules.leadFridayFirst,false);assert(result.BAN_PLACE.some(row=>row.d===4&&row.p===1));
  assert.deepEqual(checkTimetable(model,result,{...result.options,rules:{leadFridayFirst:true}}).errors,['부장 금1']);
  assert(result.BAN_PLACE.some(row=>row.d===0&&row.p===1));
  assert(!result.BAN_PLACE.some(row=>row.d===2&&row.p===4));
  assert.equal(result.options.firstLastDays.first[0],1);
  assert.equal(result.options.dailyMax[2],4);
  assert.equal(result.options.fixedPlacements.length,1);
  assert.deepEqual(Object.keys(result.options.teacherAvailability),['가상강사']);
  assert.deepEqual(result.options.teacherDayHours,{가상강사:exactDays});
  assert.deepEqual(exactDays.map((_,d)=>result.BAN_PLACE.filter(row=>row.d===d).length),exactDays);
  startStage('Excel export and mobile reload');
  const excelDownload=page.waitForEvent('download');await page.locator('#excel').click();const excel=await excelDownload;assert.equal(excel.suggestedFilename(),'result.xlsx');
  const bytes=[...await readFile(await excel.path())];
  assert.match(new TextDecoder().decode(Uint8Array.from(bytes)),/주 31시간/);
  await page.evaluate(()=>TTAssets.load('xlsx'));
  const workbook=await page.evaluate(bytes=>{const wb=XLSX.read(new Uint8Array(bytes),{type:'array',cellStyles:true});return {names:wb.SheetNames,data:wb.SheetNames.map(name=>({rows:XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,defval:''}),widths:wb.Sheets[name]['!cols'].map(c=>c.wch)}))};},bytes);
  const excelOptions=workbook.data[3].rows.find(([label])=>label==='옵션')[1];
  assert.deepEqual(JSON.parse(excelOptions).teacherDayHours,{가상강사:exactDays});
  const expected=workbookData(model,result);assert.deepEqual(workbook.names,expected.map(s=>s.name));
  for(let i=0;i<4;i++){
    const trim=rows=>{const copy=rows.map(r=>{const x=[...r];while(x.at(-1)==='')x.pop();return x;});while(!copy.at(-1)?.length)copy.pop();return copy;};
    assert.deepEqual(trim(workbook.data[i].rows),trim(expected[i].rows));
    assert.deepEqual(workbook.data[i].widths,expected[i].widths);
  }
  await page.screenshot({path:'test-results/browser-solver-desktop.png',fullPage:true});
  await resizeViewport(page,{width:390,height:844});
  for(const summary of await panels.locator('summary').all())if(await summary.evaluate(el=>!el.parentElement.open))await summary.click();
  assert.equal(await teacherRows.count(),2);
  assert.equal(await fixedRows.count(),2);
  assert(await teacherRows.last().isVisible());
  assert(await fixedRows.last().isVisible());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert((await wednesday.boundingBox()).height>=44);
  assert((await dayHours.first().boundingBox()).height>=44);
  const buttonBox=await wednesday.boundingBox(),selectBox=await dayHours.nth(2).boundingBox();
  assert(selectBox.y>=buttonBox.y+buttonBox.height);
  assert.equal(selectBox.x,buttonBox.x);
  await page.screenshot({path:'test-results/browser-solver-mobile.png',fullPage:true});
  for(const [id,value] of Object.entries({startLimit:'',limit3:'-1',workers:'0'}))await page.locator('#'+id).fill(value);
  assert.equal(await page.locator('#run').isDisabled(),true);
  await page.reload();await page.locator('#run:enabled').waitFor();assert.equal(await page.locator('#warm-run').inputValue(),'saved');assert.match(await page.locator('#warm-summary').innerText(),/100%/);assert(await page.locator('#login').isHidden());
  assert.equal(await page.locator('#limit1').inputValue(),'20');assert.equal(await page.locator('#limit2').inputValue(),'0');assert.equal(await page.locator('#workers').inputValue(),defaultWorkers);
  assert.equal(await page.locator('#startLimit').inputValue(),'0');assert.equal(await page.locator('#limit3').inputValue(),'120');
  assert.equal(await leadRule.inputValue(),'false');assert.equal(await page.locator('#summary-roles').innerText(),'부장 1명 · 강사 1명 · 1개 꺼짐 · 세부값 변경');
  assert.equal(await calendar.getByLabel('수업 칸 월 1교시',{exact:true}).isChecked(),true);
  assert.equal(await page.getByLabel('하루 최소',{exact:true}).inputValue(),'1');
  assert.match(await page.locator('#draft-status').innerText(),/복원.*고급 입력은 기본값/);
  const outsideLeadCell=leadCells.getByLabel('부장 제외 칸 수 4교시',{exact:true});
  assert.equal(await outsideLeadCell.isDisabled(),true);
  assert.equal(await outsideLeadCell.isChecked(),false);
  assert.equal(await teacherRows.count(),2);
  assert.equal(await teacherRows.first().locator('[data-availability-teacher]').inputValue(),'가상강사');
  assert.equal(await teacherRows.last().locator('[data-availability-teacher]').inputValue(),'');
  assert.deepEqual(await dayHours.evaluateAll(items=>items.map(el=>Number(el.value))),exactDays);
  assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('timetable.solver.settings:2027-1')).options.teacherDayHours),{가상강사:exactDays});
  assert.equal(await teacherRows.last().getByLabel('교사 배치 가능 칸 월 1교시',{exact:true}).isChecked(),true);
  assert.equal(await fixedRows.count(),2);
  assert.equal(await fixedRows.first().locator('[data-fixed-subject]').inputValue(),'가상과목');
  assert.equal(await fixedRows.last().locator('[data-fixed-grade]').inputValue(),'3');
  assert.equal(await fixedRows.last().locator('[data-fixed-subject]').inputValue(),'');
  assert.equal(await fixedRows.last().getByLabel('고정 배치 칸 목 2교시',{exact:true}).isChecked(),true);
  startStage('fallback warm solve and cancellation');
  // Exercise the shipped fallback and pthread assets, even on Edge with JSPI.
  await page.route('**/solver/worker.js',async route=>{const response=await route.fetch();await route.fulfill({response,body:'WebAssembly.promising=undefined;\n'+await response.text()});});
  await page.locator('#advanced summary').click();
  for(const [id,value] of Object.entries({limit1:'20',limit2:'0',limit3:'0',workers:'2'}))await page.locator('#'+id).fill(value);
  await page.locator('#run').click();await page.waitForFunction(()=>document.getElementById('result-status').textContent.includes('검증 통과'),{},{timeout:60000});
  const againDownload=page.waitForEvent('download');await page.locator('#json').click();const again=JSON.parse(await readFile(await(await againDownload).path(),'utf8'));assert.equal(again.warmStart.matchRate,1);assert.equal(again.stages[0].reason,'previous_result');
  assert(wasmRequests.some(url=>url.endsWith('cp_sat_runtime_asyncify.wasm')));
  await page.locator('#warm-clear').click();await page.locator('#warm-file').setInputFiles({name:'result.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(result))});await page.waitForFunction(()=>document.getElementById('warm-summary').textContent.includes('100%'));
  await page.locator('#run').click();await page.locator('#cancel').click();assert.match(await page.locator('#progress').innerText(),/취소/);assert(await page.locator('#run').isEnabled());await page.waitForTimeout(1000);assert.match(await page.locator('#progress').innerText(),/취소/);
  await h.sql("UPDATE ca_sheets SET payload=json_set(payload,'$.department.status','draft') WHERE id='test'");await page.locator('#reload').click();await page.waitForFunction(()=>document.getElementById('validation').textContent.includes('오류'));assert(await page.locator('#run').isDisabled());
  startStage('allocation changes and non-overlap rules');
  C.changeStatus(source,'test','draft');
  course.baseHours=28;group.slots[0].hours=28;C.setAssignment(source,group.slots[0].id,teacher.id,28);
  for(const hours of [1,2,3]){
    const instructor=C.addTeacher(source,'test','가상강사'+hours);
    const moving=C.addCourse(source,{deptId:'test',name:'가상이동과목'+hours,grade:3,baseHours:hours});
    const section=C.addGroup(source,moving.id,'3A','moving',hours);
    C.setAssignment(source,section.slots[0].id,instructor.id,hours);
  }
  C.changeStatus(source,'test','submitted');C.changeStatus(source,'test','locked');
  S.invalidateParts(source);
  await h.sql("UPDATE ca_sheets SET payload=?,revision=8 WHERE id='test'",JSON.stringify(S.departmentPart(source,'test')));
  await page.locator('#reload').click();
  await page.locator('#issues').getByText(/지정한 요일별 수업 시간 합이 주 시수를 초과합니다/).waitFor();
  assert(await page.locator('#run').isDisabled());
  if(!await roles.evaluate(el=>el.closest('details').open))await roles.click();
  // The restored role settings predate the three new instructors.
  for(const hours of [1,2,3])await page.locator('#gangsa').getByLabel('가상강사'+hours,{exact:true}).check();
  const recoveredHours=[6,6,3,6,7];
  for(const day of [0,1,3])await dayHours.nth(day).selectOption(String(recoveredHours[day]));
  const placementSummary=page.locator('#summary-placement'),groups=page.locator('[data-non-overlap]');
  if(!await placementSummary.evaluate(el=>el.closest('details').open))await placementSummary.click();
  const addGroup=page.getByRole('button',{name:'+ 묶음 추가'});
  await addGroup.press('Enter');
  const scope=groups.first().getByLabel('적용 범위');
  assert.equal(await scope.inputValue(),'grade');
  await scope.selectOption('school');
  await groups.first().getByLabel('가상이동과목1',{exact:true}).check();
  await addGroup.click();
  await page.reload();
  await groups.nth(1).waitFor({state:'attached'});
  if(!await placementSummary.evaluate(el=>el.closest('details').open))await placementSummary.click();
  assert(await page.locator('#run').isDisabled());
  assert.equal(await groups.first().locator('input:checked').count(),1);
  assert.equal(await groups.last().locator('input:checked').count(),0);
  await groups.last().getByRole('button',{name:'과목 시간 겹침 금지 묶음 삭제'}).click();
  await groups.first().getByLabel('가상이동과목2',{exact:true}).check();
  assert(await page.evaluate(()=>innerWidth===390&&document.documentElement.scrollWidth<=innerWidth));
  await saveSettings.click();await page.locator('#save-settings:enabled').waitFor();
  const nonOverlapGroups=[{scope:'school',subjects:['가상이동과목1','가상이동과목2']}];
  assert.deepEqual((await readSettings()).settings.options.nonOverlapGroups,nonOverlapGroups);
  await page.evaluate(()=>sessionStorage.removeItem('timetable.solver.settings:2027-1'));
  await reopen();
  assert.equal(await scope.inputValue(),'school');
  assert.equal(await groups.locator('input:checked').count(),2);
  await page.locator('#run').click();
  await page.waitForFunction(()=>!document.getElementById('result-section').hidden
    &&document.getElementById('result-status').textContent.includes('검증 통과'),{},{timeout:60000});
  const recoveredDownload=page.waitForEvent('download');await page.locator('#json').click();
  const recovered=JSON.parse(await readFile(await (await recoveredDownload).path(),'utf8'));
  assert.equal(recovered.status,'SUCCESS');
  assert.deepEqual(recovered.options.nonOverlapGroups,nonOverlapGroups);
  assert.deepEqual(recoveredHours.map((_,d)=>recovered.BAN_PLACE.filter(row=>row.d===d).length),recoveredHours);
  assert.deepEqual(recovered.blockSlots.map(row=>row.d).sort(),[0,1,3]);
  assert.equal(await coupledCount.innerText(),'1개');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(!await placementSummary.evaluate(el=>el.closest('details').open))await placementSummary.click();
  for(const enabled of [true,false]){
    await page.locator('#rule-subjectOncePerDay').selectOption(String(enabled));
    // Supply an artSplit conflict so only the screen's advice depends on the rule switch.
    await page.evaluate(()=>{
      const NativeWorker=window.Worker;
      let active;
      window.Worker=class{
        constructor(){active=this;}
        postMessage(){}
        terminate(){}
      };
      try{
        document.getElementById('run').click();
        active.onmessage({data:{type:'result',result:{status:'INFEASIBLE',stages:[]}}});
        document.getElementById('cause-find').click();
        active.onmessage({data:{type:'cause-result',result:{kind:'single',unknown:0,timeouts:0,
          causes:[
            {rule:'subjectNonOverlap',name:'과목 시간 겹침 금지',groups:[['전 학년 · 가상이동과목1, 가상이동과목2']],complete:true},
            {rule:'artSplit',name:'2시간 연강 + 다른 날 1시간',groups:[['가상과목']],complete:true},
            {rule:'teacherAvailability',name:'교사별 배치 가능 칸',groups:[['가상강사']],complete:true},
          ]}}});
      }finally{window.Worker=NativeWorker;}
    });
    const advice=await causeResults.innerText();
    assert.match(advice,/과목·블록 배치 → 과목 시간 겹침 금지.*과목을 줄이거나 묶음을 삭제/);
    assert.match(advice,/과목·블록 배치 → 2\+1 반수업 과목에서 위 과목의 선택을 해제하세요\./);
    const followUp=/해제 후 하루 1회 제한에 걸리면 과목·블록 배치 → 하루 2회 허용 과목에 해당 과목을 추가하거나 수업 칸 패널에서 수업 칸을 늘리세요\./;
    assert.equal(followUp.test(advice),enabled);
    assert.match(advice,/이미 체크한 요일 안에서 칸을 늘리거나, 필요 없는 요일은 전체 해제하세요\./);
    assert.match(advice,/요일별 수업 시간 지정값을 조정하거나 해제하세요\./);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  startStage('non-admin denial');
  for(const role of ['teacher','student']){
    const session=await h.login(role),context=await browser.newContext();
    await context.addCookies(session.cookie.split('; ').filter(Boolean).map(value=>{const i=value.indexOf('=');return {name:value.slice(0,i),value:value.slice(i+1),domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'};}));
    const other=await context.newPage();await other.goto(base+'/solver.html');await other.locator('#login:visible').waitFor();assert(await other.locator('#workspace').isHidden());assert(await other.locator('#run').isDisabled());await context.close();
  }
  assert(requests.every(p=>['adminBootstrap','courseWorkspace','solverSettings','saveSolverSettings','passwordParameters','login','logout'].includes(p.split('/').pop())));assert.deepEqual(errors,[]);
  console.log('PASS browser solver: real Miniflare asset headers, isolation, admin cookie login, settings save/load and conflicts, live diagnosis and cause search, stale worker callbacks, WASM solve/check, exact teacher day hours and day toggles at 390px, four Excel sheets, IndexedDB reload/warm solve, upload, cancellation, validation and non-admin denial');
}catch(error){
  console.error(error);
  process.exitCode=1;
}finally{
  startStage('browser.close');
  await browser?.close();
  startStage('harness.close');
  await h.close();
  timeout.unref();
}
