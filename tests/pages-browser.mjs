import {assertWindowed,chromiumChannel,disableFullscreen,resizeViewport} from './browser-viewport.mjs';
import {clickMenu} from './navigation-helper.mjs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {harness} from './harness.mjs';
import {backup} from './fixture.mjs';
import {demoSeed} from '../modules/allocation/tests/fixtures/demo.js';
import '../scripts/build-pages.mjs';
// Reserved test hosts only. Every browser request is fulfilled locally or aborted.
const pages='https://timetable-pages.test',api='https://timetable-api.test',h=await harness({frontendOrigin:pages,course:true});
const cookieAdmin=await h.login();assert((await h.mutation('restore',{backup:backup()},cookieAdmin.cookie)).ok);
const tabKey='timetable.tabSession';
const virtualPeers=new WeakMap();
let browser,bootstrapGate,beforeCourseTerm;const errors=[],requests=[],steps=[];await mkdir('test-results',{recursive:true});
async function step(name,fn){await fn();steps.push(name);console.log('PASS '+name);}
try{
 browser=await chromium.launch({headless:true,channel:chromiumChannel});
 const context=await browser.newContext({viewport:{width:390,height:844}});
 await disableFullscreen(context);
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 // An unusable third-party cookie must never be needed or sent by the Pages app.
 await context.addCookies([{name:'__Host-tt_admin',value:'0'.repeat(64),domain:'timetable-api.test',path:'/',secure:true,httpOnly:true,sameSite:'None'}]);
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===pages){
   const relative=url.pathname.replace(/^\/curriculum\/?/,'')||'index.html',path=resolve('.cache/pages-site',relative);
   if(!path.startsWith(resolve('.cache/pages-site')))return route.abort();
   try{let body=await readFile(path);if(relative==='config.js'){const config=JSON.parse(body.toString().replace(/^window.TIMETABLE_CONFIG=/,'').replace(/;\s*$/,''));config.apiBase=api+'/api/';body=Buffer.from('window.TIMETABLE_CONFIG='+JSON.stringify(config)+';');}return await route.fulfill({status:200,contentType:({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(path)]||'application/octet-stream',body});}catch{return route.fulfill({status:404,body:'Not found'});}
  }
  if(url.origin===api&&url.pathname.startsWith('/api/')){
   if(url.pathname==='/api/bootstrap'&&bootstrapGate)await bootstrapGate;
   assert.equal(req.headers().cookie,undefined);requests.push({action:url.pathname.slice(5),method:req.method(),origin:req.headers().origin,authorized:Boolean(req.headers().authorization)});
   if(beforeCourseTerm&&url.pathname==='/api/courseWorkspace'&&req.method()==='POST'){
    const call=req.postDataJSON();
    if(call.path==='/term'&&call.method==='GET'){
     const before=beforeCourseTerm;beforeCourseTerm=null;
     await before(req);
    }
   }
   const peer=virtualPeers.get(req.frame().page());
   const response=await h.mf.dispatchFetch(req.url(),{method:req.method(),headers:{...req.headers(),...(peer?{'CF-Connecting-IP':peer}:{})},...(['GET','OPTIONS'].includes(req.method())?{}:{body:req.postData()||'{}'})});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  }
  return route.abort();
 });
 const idle=()=>page.waitForFunction(()=>document.body.dataset.loading==='false');
 const login=async()=>{await page.locator('#password').fill('1234');await page.locator('form[data-form=login] button').click();await clickMenu(page,page.locator('.admin-nav [data-tab=students]'));await page.locator('[data-action=new-student]').waitFor();await idle();};
 await step('desktop and mobile sidebar preserve navigation, focus, scroll and display preferences',async()=>{
  const title='교육과정 편성·운영 지원 도구',credit='기획·개발: 첨단고등학교 정준홍';
  const panel=page.locator('#sidebar'),opener=page.locator('[data-sidebar-open]'),toggle=panel.locator('[data-sidebar-toggle]');
  const selected=panel.locator('[data-tab=students]');
  await resizeViewport(page,{width:1920,height:1080});
  await page.goto(pages+'/curriculum/admin.html');await idle();assert(await panel.isHidden());assert(await opener.isHidden());await login();
  assert.equal(await page.title(),title);assert.equal(await panel.locator('.program-title').innerText(),title);
  assert.equal(await panel.locator('.sidebar-credit').innerText(),credit);
  assert.deepEqual(await panel.locator('nav button').allTextContents(),['학생 시간표','분반배정','학생','시수배당표','시간표','이동수업 배치표','결보강','설정']);
  assert.equal(await selected.getAttribute('aria-current'),'page');
  await page.screenshot({path:'test-results/curriculum-sidebar-desktop.png'});
  const expanded=await page.locator('#workspace').evaluate(el=>el.clientWidth);
  await toggle.click();await page.waitForFunction(()=>document.getElementById('sidebar').clientWidth===63);
  assert(await page.locator('#workspace').evaluate(el=>el.clientWidth)>expanded);
  assert(await selected.locator('svg').isVisible());assert.equal(await selected.getAttribute('title'),'학생');
  assert(await selected.locator('.nav-label').isHidden());assert(await panel.locator('.sidebar-credit').isHidden());
  await page.reload();await page.locator('#student-table').waitFor();await idle();
  assert.equal(await toggle.getAttribute('aria-label'),'메뉴 펼치기');await toggle.click();
  await resizeViewport(page,{width:390,height:844});await opener.waitFor();
  await page.waitForFunction(()=>document.getElementById('sidebar').getAttribute('aria-hidden')==='true');
  assert(await page.locator('.compact-program-title').isVisible());
  await opener.click();assert.equal(await panel.getAttribute('aria-modal'),'true');
  assert(await page.locator('#workspace').evaluate(el=>el.inert));assert.equal(await page.evaluate(()=>document.body.style.position),'fixed');
  assert(await toggle.evaluate(el=>el===document.activeElement));assert.equal(await panel.locator('.sidebar-credit').innerText(),credit);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.tab),'settings');
  await resizeViewport(page,{width:390,height:320});
  assert(await panel.locator('nav').evaluate(el=>el.scrollHeight>el.clientHeight));
  const footerY=await panel.locator('footer').evaluate(el=>el.getBoundingClientRect().y);
  await panel.locator('nav').evaluate(el=>el.scrollTop=el.scrollHeight);
  assert.equal(await panel.locator('footer').evaluate(el=>el.getBoundingClientRect().y),footerY);
  await resizeViewport(page,{width:390,height:844});
  await page.screenshot({path:'test-results/curriculum-sidebar-mobile.png'});
  await page.keyboard.press('Escape');assert(await opener.evaluate(el=>el===document.activeElement));
  await opener.click();await page.locator('.sidebar-backdrop').click({position:{x:370,y:80}});
  assert.equal(await opener.getAttribute('aria-expanded'),'false');
  await opener.click();await toggle.click();assert.equal(await opener.getAttribute('aria-expanded'),'false');
  await clickMenu(page,selected);await idle();assert.equal(await opener.getAttribute('aria-expanded'),'false');
  assert(await page.locator('#student-table').isVisible());
  await clickMenu(page,panel.locator('nav button').first());
  await page.locator('#student-number').fill('30101');await page.locator('form[data-form=student] button').click();
  await page.locator('.tt').waitFor();await idle();assert(await page.evaluate(()=>TTApi.hasSession('admin')));
  assert.equal(await page.getByRole('heading',{name:'학생 시간표',exact:true}).count(),0);
  await opener.click();await page.reload();await idle();
  await panel.and(page.locator('[aria-modal=true]')).waitFor();await idle();
  await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>document.body.style.position),'');
  await resizeViewport(page,{width:820,height:760});await opener.click();
  await resizeViewport(page,{width:1920,height:1080});
  await page.waitForFunction(()=>!document.getElementById('workspace').inert&&document.body.style.position==='');
  await resizeViewport(page,{width:390,height:844});
  await page.locator('[data-action=logout]').click();await idle();
 });
 await step('a slow public bootstrap never blocks typing or login; prepared credentials are used once',async()=>{
  let release;bootstrapGate=new Promise(resolve=>release=resolve);
  await page.goto(pages+'/curriculum/teacher.html');await idle();
  assert(await page.locator('#password').isEnabled());
  await page.waitForFunction(()=>window.TIMETABLE_PERF?.some(r=>r.action==='passwordParameters'));
  const prepared=requests.filter(r=>r.action==='passwordParameters').length;
  await page.locator('#password').fill('1234');await page.locator('form[data-form=login] button').click();
  await page.locator('[data-action=teacher-tab]').first().waitFor({state:'attached'});await idle();
  assert.equal(requests.filter(r=>r.action==='passwordParameters').length,prepared,'login consumes the prefetched public parameters');
  release();bootstrapGate=null;
  await page.waitForFunction(()=>window.TIMETABLE_PERF?.some(r=>r.action==='bootstrap'));
  assert(await page.locator('form[data-form=teacher]').isVisible());
  const first=page.locator('#sidebar-menu button').first();assert.equal(await first.textContent(),'학생 시간표');
  await clickMenu(page,first);await page.locator('#student-number').fill('30101');
  await page.locator('form[data-form=student] button').click();await page.locator('.tt').waitFor();await idle();
  assert(await page.evaluate(()=>TTApi.hasSession('teacher')));
  assert.equal(await page.getByRole('heading',{name:'학생 시간표',exact:true}).count(),0);
  await clickMenu(page,page.locator('[data-action=teacher-tab][data-tab=timetable]'));
  assert(await page.locator('form[data-form=teacher]').isVisible());
 });
 await step('Pages 교사는 로그인 유지 미선택으로 같은 탭 새로고침에서만 복원된다',async()=>{
  assert(await page.evaluate(key=>{const s=JSON.parse(sessionStorage.getItem(key));return s?.role==='teacher'&&/^[a-f0-9]{64}$/.test(s.token)&&localStorage.getItem('timetable.rememberedTeacher')===null;},tabKey));
  const before=requests.filter(r=>r.action==='login').length;
  await page.reload();await page.locator('form[data-form=teacher]').waitFor();await idle();
  assert.equal(requests.filter(r=>r.action==='login').length,before);
  const separate=await context.newPage();
  try{
   await separate.goto(pages+'/curriculum/teacher.html');await separate.locator('#password').waitFor();
   assert(await separate.evaluate(key=>window.opener===null&&sessionStorage.getItem(key)===null&&!TTApi.hasSession('teacher'),tabKey));
  }finally{await separate.close();}
 });
 await step('Pages displays the mobile student timetable without leaving its own origin',async()=>{
  await page.goto(pages+'/curriculum/');await idle();assert(await page.locator('#sidebar').isHidden());
  const before=requests.filter(r=>r.action==='passwordParameters').length;
  assert.equal(await page.locator('#login-role').inputValue(),'student');assert(await page.locator('#password').isHidden());
  await page.locator('#login-student-number').fill('30101');await page.locator('form[data-form=login] button').click();await page.locator('.tt').waitFor();await idle();
  assert.equal(await page.locator('#header .top-actions').innerText(),'로그아웃');
  assert.equal(await page.getByRole('heading',{name:'학생 시간표',exact:true}).count(),0);
  assert.equal(requests.filter(r=>r.action==='passwordParameters').length,before);
  assert.deepEqual(await page.locator('#sidebar-menu button').allTextContents(),['학생 시간표']);await idle();assert.equal(new URL(page.url()).origin,pages);assert.equal(await page.locator('.tt tbody tr').count(),7);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 });
 await step('Teacher can resume from a new tab and logout removes the remembered session',async()=>{
  const teacher=await context.newPage();
  await teacher.goto(pages+'/curriculum/');
  await teacher.locator('#login-role').selectOption('teacher');
  await teacher.locator('#remember-teacher').check();
  await teacher.locator('#password').fill('1234');
  await teacher.locator('form[data-form=login] button').click();
  await teacher.locator('[data-action=logout]').waitFor();
  const remaining=await teacher.evaluate(()=>JSON.parse(localStorage.getItem('timetable.rememberedTeacher')).expiresAt-Date.now());
  assert(remaining>399*86400000&&remaining<=400*86400000);
  await clickMenu(teacher,teacher.locator('[data-tab=studentTimetable]'));
  await teacher.locator('#student-number').waitFor();
  await teacher.close();
  const resumed=await context.newPage();
  await resumed.goto(pages+'/curriculum/');
  await resumed.locator('#student-number').waitFor();
  assert.equal(await resumed.locator('#header a, #sidebar a.program-title').count(),0);
  await resumed.locator('[data-action=logout]').click();
  await resumed.locator('#login-role').waitFor();
  assert.equal(await resumed.evaluate(()=>localStorage.getItem('timetable.rememberedTeacher')),null);
  await resumed.close();
 });
 await step('Pages admin login, real D1 save and history work without third-party cookies',async()=>{
  await page.locator('[data-action=logout]').click();await idle();assert.equal(await page.locator('#login-role').inputValue(),'student');assert(await page.locator('#sidebar').isHidden());assert(await page.locator('[data-sidebar-open]').isHidden());
  await page.goto(pages+'/curriculum/admin.html');await idle();await login();await page.locator('[data-action=edit-student]').first().click();await page.locator('#edit-name').waitFor();await idle();await page.locator('#edit-name').fill('Pages입력보호');await page.locator('form[data-form=save-student] button.primary').click();await page.waitForFunction(()=>!document.querySelector('#modal').open);await idle();assert.equal((await h.api('adminStudent',{id:'student-one'},cookieAdmin.cookie)).data.student.name,'Pages입력보호');assert.equal(new URL(page.url()).origin,pages);
  assert(await page.evaluate(key=>{const s=JSON.parse(sessionStorage.getItem(key));return s?.role==='admin'&&/^[a-f0-9]{64}$/.test(s.token)&&s.expiresAt>Date.now()&&!/[a-f0-9]{64}/.test(JSON.stringify({...localStorage}));},tabKey));
 });
 await step('Pages loads the admin solver tab for a different course term',async()=>{
  await clickMenu(page,page.locator('.admin-nav [data-tab=timetable]'));await idle();
  const solver=page.getByRole('link',{name:'브라우저에서 계산',exact:true});
  assert.equal(await solver.getAttribute('href'),api+'/solver');
  assert.equal(await solver.getAttribute('target'),'_blank');assert.match(await solver.getAttribute('rel'),/\bnoopener\b/);
  assert(await page.getByRole('button',{name:'솔버 모델 내보내기',exact:true}).isEnabled());
  const status=page.locator('#admin-content [role=status]');
  assert.equal(await status.locator('p').innerText(),'2026-1 · 점검을 통과했습니다.');
  assert(await status.getByText('통합시간표 2026-2',{exact:true}).isVisible());
 });
 await step('Pages 관리자 시수배당표가 같은 탭 새로고침 뒤 복원된다',async()=>{
  await clickMenu(page,page.locator('.admin-nav [data-tab=hours]'));await idle();
  const workbook=page.frameLocator('#course-pane iframe');
  await workbook.locator('.workbook').waitFor();
  assert(await workbook.getByRole('button',{name:'학교 설정',exact:true}).isVisible());
  assert(await workbook.locator('.workbook-brand [title="시수배당 학기"]').isVisible());
  assert.equal(await workbook.locator('.platform-term').count(),0);
  await workbook.getByRole('button',{name:'학기 전환',exact:true}).click();
  const terms=workbook.getByRole('dialog',{name:'학기 전환'});
  await terms.waitFor();
  assert(await terms.getByText('통합시간표 활성 학기 2026-2',{exact:true}).isVisible());
  await terms.getByRole('button',{name:'닫기'}).click();
  assert.equal(await workbook.locator('input[type=password]').count(),0);
  assert.equal(new URL(page.url()).origin,pages);
  assert(requests.some(r=>r.action==='courseWorkspace'&&r.authorized));
  await page.screenshot({path:'test-results/course-mobile.png',fullPage:true});
  const before=requests.filter(r=>r.action==='login').length;
  await page.reload();await workbook.locator('.workbook').waitFor();await idle();
  assert.equal(await page.locator('.admin-nav [data-tab=hours]').getAttribute('aria-current'),'page');
  assert(await workbook.getByRole('button',{name:'학교 설정',exact:true}).isVisible());
  assert.equal(requests.filter(r=>r.action==='login').length,before);
  const separate=await context.newPage();
  try{
   await separate.goto(pages+'/curriculum/admin.html');await separate.locator('#password').waitFor();
   assert(await separate.evaluate(key=>window.opener===null&&sessionStorage.getItem(key)===null&&!TTApi.hasSession('admin'),tabKey));
  }finally{await separate.close();}
 });
 await step('Pages 로그아웃은 탭 세션을 지우고 새로고침 뒤 로그인 화면을 표시한다',async()=>{
  await page.locator('[data-action=logout]').click();await page.locator('#login-role').waitFor();await idle();
  assert(await page.evaluate(key=>!TTApi.hasSession('admin')&&sessionStorage.getItem(key)===null,tabKey));
  await page.reload();await page.locator('#login-role').waitFor();assert(await page.locator('#sidebar').isHidden());
  await page.locator('#login-role').selectOption('admin');
 });
 await step('Pages 만료된 탭 세션을 지우고 재로그인을 요구한다',async()=>{
  const expired=await context.newPage();
  try{
   await expired.goto(pages+'/curriculum/admin.html');
   await expired.locator('#password').fill('1234');await expired.locator('form[data-form=login] button').click();
   await expired.locator('[data-action=logout]').waitFor();
   const deadline=await expired.evaluate(key=>JSON.parse(sessionStorage.getItem(key)).expiresAt,tabKey);
   await expired.clock.setFixedTime(deadline+1);
   await expired.reload();await expired.locator('#password').waitFor();
   assert(await expired.evaluate(key=>sessionStorage.getItem(key)===null&&!TTApi.hasSession('admin'),tabKey));
  }finally{await expired.close();}
 });
 await step('a late Pages term AUTH_REQUIRED leaves the new admin session intact',async()=>{
  const staleTerm=Promise.withResolvers(),termStarted=Promise.withResolvers();
  beforeCourseTerm=()=>{termStarted.resolve();return staleTerm.promise;};
  try{
   await login();await termStarted.promise;
   await page.locator('[data-action=logout]').click();await idle();
   await page.locator('#login-role').selectOption('admin');await login();
   await page.evaluate(key=>{window.testCurrentTabSession=sessionStorage.getItem(key);},tabKey);
   const term=page.frameLocator('#section-assignment-pane iframe').locator('#targetTerm');
   await term.filter({hasText:'2026학년도 1학기'}).waitFor({state:'attached'});
   const completed=await page.evaluate(()=>TIMETABLE_PERF.filter(r=>r.action==='courseWorkspace').length);
   const rejected=page.waitForResponse(response=>response.url()===api+'/api/courseWorkspace'&&response.status()===401);
   staleTerm.resolve();
   assert.equal((await (await rejected).json()).code,'AUTH_REQUIRED');
   await page.waitForFunction(count=>TIMETABLE_PERF.filter(r=>r.action==='courseWorkspace').length>count,completed);
   assert(await page.evaluate(()=>TTApi.hasSession('admin')));
   assert(await page.evaluate(key=>Boolean(window.testCurrentTabSession)&&window.testCurrentTabSession===sessionStorage.getItem(key),tabKey));
   assert(await page.locator('#student-table').isVisible());
   assert.equal(await page.evaluate(async()=>(await TTApi.request('adminBootstrap',{workspaceOnly:true})).store.term),'2026-2');
  }finally{staleTerm.resolve();}
 });
 await step('a current Pages term AUTH_REQUIRED clears the session and reopens login',async()=>{
  await page.locator('[data-action=logout]').click();await idle();
  await page.locator('#login-role').selectOption('admin');
  beforeCourseTerm=async req=>{
   const revoked=await h.mf.dispatchFetch(api+'/api/logout',{method:'POST',headers:req.headers(),body:'{}'});
   assert(revoked.ok);
  };
  const rejected=page.waitForResponse(response=>response.url()===api+'/api/courseWorkspace'&&response.status()===401);
  await page.locator('#password').fill('1234');
  await page.locator('form[data-form=login] button').click();
  assert.equal((await (await rejected).json()).code,'AUTH_REQUIRED');
  await page.waitForFunction(key=>!TTApi.hasSession('admin')&&sessionStorage.getItem(key)===null,tabKey);
  assert.equal(await page.locator('#login-role').inputValue(),'admin');
  assert(await page.locator('#sidebar').isHidden());
  await page.reload();await page.locator('#password').waitFor();assert(await page.locator('#sidebar').isHidden());
 });
 await step('Separate password buttons select the intended role and preserve unsaved settings',async()=>{
  await login();await clickMenu(page,page.locator('[data-action=admin-tab]').filter({hasText:'설정',exact:true}));await idle();
  assert.equal(await page.locator('#password-role').count(),0);assert.equal(await page.locator('[data-action=password-dialog]').count(),2);
  const teacher=await h.login('teacher');
  const activeTeacher=await context.newPage();
  await activeTeacher.goto(pages+'/curriculum/teacher.html');
  await activeTeacher.locator('#password').fill('1234');await activeTeacher.locator('form[data-form=login] button').click();
  await activeTeacher.locator('[data-action=logout]').waitFor();
  const preparedTeacher=await context.newPage();
  await preparedTeacher.goto(pages+'/curriculum/teacher.html');
  await preparedTeacher.waitForFunction(()=>window.TIMETABLE_PERF?.some(r=>r.action==='passwordParameters'));
  await page.locator('#set-school').fill('비밀번호 변경 중 설정 유지');
  await page.getByRole('button',{name:'교사 비밀번호 변경',exact:true}).click();
  assert.equal(await page.locator('#modal h2').textContent(),'교사 비밀번호 변경');
  assert.equal(await page.locator('form[data-form=password]').getAttribute('data-role'),'teacher');
  await page.locator('#password-current').fill('1234');await page.locator('#password-new').fill('교사5678');await page.locator('#password-confirm').fill('다른비밀번호');
  const before=requests.filter(r=>r.action==='changePassword').length;
  await page.locator('form[data-form=password] button.primary').click();await idle();
  assert.match(await page.locator('#toast').textContent(),/확인이 다릅니다/);assert.equal(requests.filter(r=>r.action==='changePassword').length,before);
  await page.locator('#password-confirm').fill('교사5678');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/password-teacher-mobile.png',fullPage:true});
  await page.locator('form[data-form=password] button.primary').click();await page.waitForFunction(()=>!document.querySelector('#modal').open);await idle();
  assert.equal(await page.locator('#set-school').inputValue(),'비밀번호 변경 중 설정 유지');assert.equal(await page.locator('#password-new').count(),0);
  assert.equal((await h.api('teacherBootstrap',{},teacher.cookie)).status,401);await h.login('teacher','교사5678');assert.equal((await h.api('adminBootstrap',{},cookieAdmin.cookie)).status,200);
  await activeTeacher.reload();await activeTeacher.locator('#password').waitFor();
  assert(await activeTeacher.evaluate(key=>sessionStorage.getItem(key)===null&&!TTApi.hasSession('teacher'),tabKey));
  await activeTeacher.close();
  assert(await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key))?.role==='admin',tabKey));
  await preparedTeacher.locator('#password').fill('교사5678');await preparedTeacher.locator('form[data-form=login] button').click();
  await preparedTeacher.locator('[data-action=teacher-tab]').first().waitFor({state:'attached'});
  assert.equal(await preparedTeacher.evaluate(()=>TIMETABLE_PERF.filter(r=>r.action==='login').length),2,'changed credentials refresh the prepared epoch and retry once');
  await preparedTeacher.close();
 });
 await step('Admin password button requires a fresh login and revokes existing admin sessions',async()=>{
  const teacher=await h.login('teacher','교사5678');
  await resizeViewport(page,{width:1440,height:1000});
  await page.getByRole('button',{name:'관리자 비밀번호 변경',exact:true}).click();
  assert.equal(await page.locator('#modal h2').textContent(),'관리자 비밀번호 변경');
  assert.equal(await page.locator('form[data-form=password]').getAttribute('data-role'),'admin');assert.equal(await page.locator('#password-new').inputValue(),'');
  await page.locator('#password-current').fill('1234');await page.locator('#password-new').fill('관리자5678');await page.locator('#password-confirm').fill('관리자5678');
  await page.screenshot({path:'test-results/password-admin-desktop.png',fullPage:true});
  await page.locator('form[data-form=password] button.primary').click();await page.locator('#password').waitFor();await idle();
  assert.equal((await h.api('adminBootstrap',{},cookieAdmin.cookie)).status,401);assert.equal((await h.api('teacherBootstrap',{},teacher.cookie)).status,200);
  assert(await page.evaluate(key=>!TTApi.hasSession('admin')&&sessionStorage.getItem(key)===null,tabKey));await page.locator('#password').fill('관리자5678');await page.locator('form[data-form=login] button').click();await page.locator('[data-action=password-dialog]').first().waitFor();await idle();
 });

 let adminPassword='관리자5678';
 for(const statement of demoSeed().trim().split(/;\s*/).filter(Boolean))
  await h.sql(statement.replace(/\b(FROM|INTO|UPDATE) (workspace|sheets)\b/g,'$1 ca_$2'));
 const fixtureAdmin=await h.login('admin',adminPassword);
 const fixtureSettings=(await h.api('adminBootstrap',{},fixtureAdmin.cookie)).data.store.settings;
 assert((await h.mutation('saveSettings',{settings:{...fixtureSettings,courseAllocationTeachers:true}},fixtureAdmin.cookie)).ok);
 const editor=await context.newPage(),otherAdmin=await context.newPage();
 for(const [tab,peer] of [[editor,'192.0.2.10'],[otherAdmin,'192.0.2.11']]){
  virtualPeers.set(tab,peer);tab.on('pageerror',e=>errors.push(e.message));
  await resizeViewport(tab,{width:1440,height:1000});
  await tab.goto(pages+'/curriculum/admin.html');
 }
 const courseFrame=editor.locator('#course-pane iframe'),book=editor.frameLocator('#course-pane iframe');
 const teacherName=book.locator('[data-edit=teacher-name][data-id=teacher-d1]'),sheetSave=book.locator('[data-action=save-sheet]');
 const chooseSheet=id=>book.locator('[data-sheet="'+id+'"]').click();
 const signIn=async(tab,role,password)=>{
  await tab.locator('#login-role').selectOption(role);
  await tab.locator('#password').fill(password);
  await tab.locator('form[data-form=login] button').click();
  await tab.locator('[data-action=logout]').waitFor();
 };
 const openCourse=async()=>{await clickMenu(editor,editor.locator('#sidebar [data-tab=hours]'));await book.locator('.workbook').waitFor();};
 const setDraft=async name=>{await teacherName.fill(name);await teacherName.press('Tab');};
 const markFrame=()=>editor.evaluate(()=>{window.reviewCourseFrame=document.querySelector('#course-pane iframe');});
 const sameFrame=()=>editor.evaluate(()=>window.reviewCourseFrame===document.querySelector('#course-pane iframe'));
 const responseFor=(path,request)=>request.url()===api+'/api/courseWorkspace'&&request.postDataJSON()?.method==='PUT'&&request.postDataJSON()?.path===path;
 const rejectedWrite=async(path,click)=>{
  const response=editor.waitForResponse(r=>responseFor(path,r.request()));
  await click();
  const result=await response;assert.equal(result.status(),401);assert.equal((await result.json()).code,'AUTH_REQUIRED');
  await editor.locator('#password').waitFor();
  assert(await sameFrame());assert(await courseFrame.isHidden());
  assert(await editor.evaluate(key=>sessionStorage.getItem(key)===null&&!TTApi.hasSession('admin'),tabKey));
 };
 const saveDraft=async expected=>{
  const response=editor.waitForResponse(r=>responseFor('/sheets/d1',r.request()));
  await sheetSave.click();assert.equal((await response).status(),200);
  await book.getByText('저장됨',{exact:true}).waitFor();
  assert.equal((await h.sql("SELECT json_extract(payload,'$.teachers[0].name') AS name FROM ca_sheets WHERE id='d1'")).results[0].name,expected);
 };
 const changeAdminFromOtherTab=async next=>{
  await signIn(otherAdmin,'admin',adminPassword);
  await clickMenu(otherAdmin,otherAdmin.locator('#sidebar [data-tab=settings]'));
  await otherAdmin.getByRole('button',{name:'관리자 비밀번호 변경',exact:true}).click();
  await otherAdmin.locator('#password-current').fill(adminPassword);
  await otherAdmin.locator('#password-new').fill(next);
  await otherAdmin.locator('#password-confirm').fill(next);
  const response=otherAdmin.waitForResponse(r=>r.url()===api+'/api/changePassword');
  await otherAdmin.locator('form[data-form=password] button.primary').click();
  assert.equal((await response).status(),200);await otherAdmin.locator('#password').waitFor();
  adminPassword=next;
 };
 const resumeEditor=async()=>{await signIn(editor,'admin',adminPassword);await courseFrame.waitFor();};
 await step('Pages 시수배당 삭제 401 뒤 같은 iframe과 다른 교과군 미저장 입력을 복원한다',async()=>{
  await signIn(editor,'admin',adminPassword);await openCourse();await markFrame();
  await setDraft('가상삭제401보존');
  await chooseSheet('d2');await book.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
  await book.locator('[data-action=delete-dept]').click();
  const confirm=book.locator('#dialog');
  await changeAdminFromOtherTab('가상관리자9012');
  await rejectedWrite('/global',()=>confirm.getByRole('button',{name:'삭제',exact:true}).click());
  await resumeEditor();assert(await sameFrame());
  await confirm.getByRole('button',{name:'취소',exact:true}).click();
  assert(await book.locator('[data-sheet=d2]').isVisible());
  await chooseSheet('d1');assert.equal(await teacherName.inputValue(),'가상삭제401보존');
  await saveDraft('가상삭제401보존');
  assert.equal((await h.sql("SELECT count(*) AS n FROM ca_sheets WHERE id='d2'")).results[0].n,1);
 });
 await step('Pages 시수배당 저장 401 뒤 같은 역할과 학기의 입력을 다시 저장한다',async()=>{
  await markFrame();await setDraft('가상저장401보존');
  await changeAdminFromOtherTab('가상관리자3456');
  await rejectedWrite('/sheets/d1',()=>sheetSave.click());
  await resumeEditor();assert(await sameFrame());assert.equal(await teacherName.inputValue(),'가상저장401보존');
  await editor.getByText('이전 세션의 미저장 입력을 복원했습니다',{exact:true}).waitFor();
  await saveDraft('가상저장401보존');
 });
 await step('Pages 시수배당 작업본은 다른 역할 재로그인과 명시적 로그아웃에서 폐기한다',async()=>{
  await markFrame();await setDraft('가상역할변경폐기');
  await h.sql("DELETE FROM sessions WHERE role='admin'");
  await rejectedWrite('/sheets/d1',()=>sheetSave.click());
  await signIn(editor,'teacher','교사5678');
  assert(await editor.evaluate(()=>!window.reviewCourseFrame.isConnected));
  await openCourse();assert.equal(await teacherName.inputValue(),'가상저장401보존');
  await markFrame();await setDraft('가상로그아웃폐기');
  await assertWindowed(editor);
  editor.once('dialog',dialog=>dialog.accept());
  await editor.locator('[data-action=logout]').click();await editor.locator('#login-role').waitFor();
  assert(await editor.evaluate(()=>!window.reviewCourseFrame.isConnected));
  await signIn(editor,'admin',adminPassword);await openCourse();
  assert.equal(await teacherName.inputValue(),'가상저장401보존');
 });
 for(const [module,change] of [
  ['운영',async admin=>{
   assert((await h.mutation('createTerm',{term:'2027-1'},admin.cookie)).ok);
   assert((await h.mutation('switchTerm',{term:'2027-1'},admin.cookie)).ok);
  }],
  ['시수배당',async admin=>{
   assert((await h.api('courseWorkspace',{role:'admin',path:'/term',method:'POST',data:{term:'2027-2'}},admin.cookie)).ok);
  }]
 ])await step(`Pages 시수배당 작업본은 ${module} 학기가 달라지면 폐기한다`,async()=>{
  await markFrame();await setDraft('가상학기변경폐기');
  await h.sql("DELETE FROM sessions WHERE role='admin'");
  await rejectedWrite('/sheets/d1',()=>sheetSave.click());
  await change(await h.login('admin',adminPassword));
  await resumeEditor();assert(await editor.evaluate(()=>!window.reviewCourseFrame.isConnected));
  if(module==='운영')assert.equal(await teacherName.inputValue(),'가상저장401보존');
  else await book.getByRole('heading',{name:'새 교과군',exact:true}).waitFor();
 });
 await editor.close();await otherAdmin.close();
 // Intercepted browser requests can omit network preflights; pages-api.test covers them separately.
 assert(requests.filter(r=>r.method==='POST').every(r=>r.origin===pages));assert(requests.some(r=>r.action==='saveStudent'&&r.authorized));assert.deepEqual(errors,[]);
 await writeFile('test-results/pages-browser.json',JSON.stringify({steps,requests,errors},null,2)+'\n');
}finally{await browser?.close();await h.close();}
