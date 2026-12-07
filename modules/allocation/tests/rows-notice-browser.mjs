import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {chromiumChannel,assertWindowed,disableFullscreen} from '../../../tests/browser-viewport.mjs';
import {clickMenu} from '../../../tests/navigation-helper.mjs';
import {createHarness} from './harness.mjs';
import {demoState} from './fixtures/demo.js';
import {checkUi} from './ui-contract.mjs';
import '../../../scripts/build.mjs';

const dir='test-results/allocation-rows-notice',viewport={width:1920,height:1080};
const draft=demoState();
draft.departments[1].status='submitted';
draft.departments.push({...draft.departments[1],id:'d3',name:'가상확정',status:'locked'});
for(const id of ['d1','d2','d3']){
  if(id==='d3'){
    draft.courses.push({...draft.courses[1],id:'course-d3',deptId:id});
    draft.teachers.push({...draft.teachers[1],id:'teacher-d3',deptId:id,rows:[{id:'row-d3',courseId:'course-d3'}]});
  }
  draft.courses.push({...draft.courses.find(course=>course.deptId===id),id:id+'-extra',name:'가상 추가 과목'});
  draft.teachers.find(teacher=>teacher.deptId===id).rows.push({id:id+'-extra',courseId:id+'-extra'});
}
const h=await createHarness(draft);
let browser;
const errors=[];
const menu=(page,tab)=>clickMenu(page,page.locator('#sidebar [data-tab="'+tab+'"]'));
const workbook=page=>page.frameLocator('#course-pane iframe:visible');
const openNotice=frame=>frame.getByRole('dialog',{name:'진입 안내',exact:true});
const notice='가상 안내 <strong>본문</strong>\n교과군별 담당 시수를 확인하세요.';
const toggleLabel='교사 시수배당표 사용 허용';
const savePath='**/api/saveSettings';

async function assertBridgeDenied(page,{noSession=false,wrongWindow=false}={}){
  const requests=[];
  const record=request=>{if(/\/api\/(adminSettings|saveSettings)$/.test(request.url()))requests.push(request.url());};
  page.on('request',record);
  try{
    const message=await page.evaluate(async ({noSession,wrongWindow})=>{
      const key='timetable.admin',session=sessionStorage.getItem(key);
      if(noSession)sessionStorage.removeItem(key);
      try{
        const source=wrongWindow?window:document.querySelector('#course-pane iframe').contentWindow;
        await window.setCourseTeacherAccess(source,false);
        return null;
      }catch(error){return error.message;}
      finally{if(noSession&&session)sessionStorage.setItem(key,session);}
    },{noSession,wrongWindow});
    assert.equal(message,'관리자 시수배당표에서 다시 시도하세요.');
    assert.deepEqual(requests,[]);
  }finally{page.off('request',record);}
}

try{
  await mkdir(dir,{recursive:true});
  const origin=await h.listen(),adminCookie=await h.login(true),teacherCookie=await h.login(false);
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  async function pageFor(role,blockStorage=false){
    const context=await browser.newContext({viewport,screen:viewport});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    if(blockStorage){
      await disableFullscreen(context);
      await context.addInitScript(()=>{
        if(window!==window.top)Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked in fixture','SecurityError');}});
      });
    }
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/'+role+'.html');
    await page.locator('#login-role').selectOption(role);
    await page.locator('#password').fill('1234');
    await page.getByRole('button',{name:'로그인',exact:true}).click();
    await page.locator('#sidebar [data-tab=hours]').waitFor({state:'attached'});
    return page;
  }
  async function openWorkbook(page){
    if(!await page.locator('#course-pane iframe:visible').count())await menu(page,'hours');
    const frame=workbook(page);
    await frame.locator('.teacher-row').first().waitFor();
    return frame;
  }
  async function leaveFullscreen(page,frame){
    if(await page.evaluate(()=>Boolean(document.fullscreenElement))){
      await frame.getByRole('button',{name:'나가기',exact:true}).click();
      await page.waitForFunction(()=>!document.fullscreenElement);
    }
    await assertWindowed(page);
  }
  async function reloadTeacher(page,frame){
    await leaveFullscreen(page,frame);
    await page.reload();
    return openWorkbook(page);
  }
  async function setNotice(value){
    const {data:{global,globalRevision}}=await h.api('/workspace','GET',{},adminCookie);
    assert((await h.api('/global','PUT',{global:{...global,notice:value},revision:globalRevision,newSheets:[],operationId:crypto.randomUUID()},adminCookie)).ok);
  }
  const settings=async()=>(await h.api('/workspace','GET',{},teacherCookie)).data?.global;
  const responseFor=(page,action)=>page.waitForResponse(response=>response.url().endsWith('/api/'+action));
  async function updatePlatformSettings(patch){
    const response=await fetch(origin+'/api/bootstrap',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:'{}'});
    const {data}=await response.json();
    const result=await h.mutation('saveSettings',{settings:{...data.settings,...patch}},adminCookie);
    assert.equal(result.status,200);
  }
  async function savePlatformSettings(page,enabled){
    await menu(page,'settings');
    const form=page.locator('form[data-form=settings]');
    assert.equal(await form.getByRole('checkbox',{name:toggleLabel}).count(),0);
    await form.locator('#set-school').fill('가상고등학교');
    const response=responseFor(page,'saveSettings');
    await form.getByRole('button',{name:'저장',exact:true}).click();
    const saved=await response;
    assert.equal(saved.request().postDataJSON().settings.courseAllocationTeachers,enabled);
    assert.equal(saved.status(),200);
  }

  const admin=await pageFor('admin');
  await savePlatformSettings(admin,true);
  const adminFrame=await openWorkbook(admin);
  assert(await openNotice(adminFrame).isHidden());
  const saveSchool=adminFrame.getByRole('button',{name:'학교 설정 저장',exact:true});
  const schoolSettings=adminFrame.getByRole('button',{name:'학교 설정',exact:true});
  const noticeField=adminFrame.getByRole('textbox',{name:'진입 안내(교사)',exact:true});
  const preview=adminFrame.getByRole('button',{name:'미리 보기',exact:true});
  const access=adminFrame.getByRole('checkbox',{name:toggleLabel,exact:true});

  const teacher=await pageFor('teacher');
  let teacherFrame=await openWorkbook(teacher);
  assert(await openNotice(teacherFrame).isHidden());
  await assertBridgeDenied(teacher);
  await schoolSettings.click();
  assert(await access.isChecked());
  await noticeField.fill(notice);
  await admin.screenshot({path:dir+'/admin-school-settings.png',animations:'disabled'});
  await leaveFullscreen(admin,adminFrame);
  await assertBridgeDenied(admin,{wrongWindow:true});
  await assertBridgeDenied(admin,{noSession:true});
  await checkUi(admin,'school-settings',dir,await (await admin.locator('#course-pane iframe:visible').elementHandle()).contentFrame());
  await preview.click();
  assert.equal(await openNotice(adminFrame).locator('.entry-notice-text').textContent(),notice);
  assert.equal(await openNotice(adminFrame).locator('strong').count(),0);
  await openNotice(adminFrame).getByRole('button',{name:'닫기',exact:true}).press('Escape');
  await openNotice(adminFrame).waitFor({state:'hidden'});
  assert(await preview.evaluate(button=>button===document.activeElement));
  assert.equal((await settings()).notice,undefined);
  await adminFrame.getByRole('button',{name:'자료',exact:true}).click();
  const draftDownload=admin.waitForEvent('download');
  await adminFrame.getByRole('menuitem',{name:'백업',exact:true}).click();
  await draftDownload;
  assert.equal(await noticeField.inputValue(),notice);
  await saveSchool.click();
  await adminFrame.locator('#toast').filter({hasText:'학교 설정 저장 완료'}).waitFor();
  assert.equal((await settings()).notice,notice);
  assert(await openNotice(adminFrame).isHidden());

  await adminFrame.getByRole('button',{name:'자료',exact:true}).click();
  const download=admin.waitForEvent('download');
  await adminFrame.getByRole('menuitem',{name:'백업',exact:true}).click();
  assert.equal(JSON.parse(await readFile(await (await download).path(),'utf8')).notice,notice);
  await adminFrame.getByRole('button',{name:'배당표',exact:true}).click();
  assert(await openNotice(adminFrame).isHidden());
  await schoolSettings.click();

  teacherFrame=await reloadTeacher(teacher,teacherFrame);
  const popup=openNotice(teacherFrame),dismiss=popup.getByRole('checkbox',{name:'오늘 다시 보지 않음',exact:true});
  await popup.waitFor();
  assert.equal(await popup.locator('.entry-notice-text').textContent(),notice);
  assert.equal(await popup.locator('.entry-notice-text').evaluate(el=>getComputedStyle(el).whiteSpace),'pre-wrap');
  assert.equal(await popup.locator('strong').count(),0);
  await teacher.screenshot({path:dir+'/teacher-entry-notice.png',animations:'disabled'});
  const close=popup.getByRole('button',{name:'닫기',exact:true});
  await close.press('Escape');
  await popup.waitFor({state:'hidden'});
  assert(await teacherFrame.locator('[data-view=sheet]').evaluate(button=>button===document.activeElement));
  await leaveFullscreen(teacher,teacherFrame);
  await menu(teacher,'timetable');
  await openWorkbook(teacher);
  assert(await popup.isHidden());
  teacherFrame=await reloadTeacher(teacher,teacherFrame);
  await popup.waitFor();
  await dismiss.check();
  await close.click();
  await popup.waitFor({state:'hidden'});
  await teacherFrame.locator('body').evaluate(()=>{
    const key=Object.keys(localStorage).find(key=>key.startsWith('course-allocation-notice:'));
    if(!key||localStorage.getItem(key)!=='1')throw Error('Missing notice dismissal');
  });
  await teacher.addInitScript(()=>{
    if(window===window.top)return;
    const getItem=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key){
      const value=getItem.call(this,key);
      if(key.startsWith('course-allocation-notice:'))window.noticeDismissalRead=value;
      return value;
    };
  });
  teacherFrame=await reloadTeacher(teacher,teacherFrame);
  await teacher.waitForFunction(()=>document.querySelector('#course-pane iframe:not([hidden])')?.contentWindow.noticeDismissalRead==='1');
  assert(await popup.isHidden());
  await teacher.addInitScript(()=>{
    if(window!==window.top){
      const NativeDate=Date;
      window.Date=class extends NativeDate{
        constructor(...args){super(...args);if(!args.length)this.setDate(this.getDate()+1);}
      };
    }
  });
  teacherFrame=await reloadTeacher(teacher,teacherFrame);
  await popup.waitFor();
  await dismiss.check();
  await leaveFullscreenAfterNotice();
  async function leaveFullscreenAfterNotice(){
    if(await popup.isVisible())await close.click();
    await popup.waitFor({state:'hidden'});
    await leaveFullscreen(teacher,teacherFrame);
  }

  const changed=notice+'\n변경된 안내';
  await setNotice(changed);
  teacherFrame=await reloadTeacher(teacher,teacherFrame);
  await popup.waitFor();
  assert.equal(await popup.locator('.entry-notice-text').textContent(),changed);
  await leaveFullscreenAfterNotice();
  const blocked=await pageFor('teacher',true),blockedFrame=await openWorkbook(blocked);
  const blockedPopup=openNotice(blockedFrame);
  await blockedPopup.waitFor();
  await checkUi(blocked,'entry-notice',dir,await (await blocked.locator('#course-pane iframe:visible').elementHandle()).contentFrame());
  await blockedPopup.getByRole('checkbox',{name:'오늘 다시 보지 않음'}).check();
  await blockedPopup.getByRole('button',{name:'닫기'}).click();
  await blockedPopup.waitFor({state:'hidden'});

  const release=Promise.withResolvers(),loadPath='**/api/courseWorkspace';
  const gate=async route=>{await release.promise;await route.continue();};
  await teacher.route(loadPath,gate,{times:1});
  try{
    const response=responseFor(teacher,'courseWorkspace');
    await teacherFrame.locator('[data-sheet=d2]').click();
    assert(await teacherFrame.locator('.teacher-row[data-teacher=teacher-d1] [data-row-drag=subject]').first().isDisabled());
    release.resolve();
    assert.equal((await response).status(),200);
  }finally{release.resolve();}

  for(const frame of [adminFrame,teacherFrame]){
    if(frame===adminFrame){
      await frame.getByRole('button',{name:'배당표',exact:true}).click();
      await frame.locator('[data-sheet=d2]').click();
    }
    for(const id of ['d2','d3']){
      if(id==='d3')await frame.locator('[data-sheet=d3]').click();
      const handles=frame.locator(`.teacher-row[data-teacher=teacher-${id}] [data-row-drag=subject]`);
      await handles.first().waitFor();
      assert.equal(await handles.count(),2);
      assert.deepEqual(await handles.evaluateAll(nodes=>nodes.map(node=>node.disabled)),[true,true]);
    }
    await frame.locator('[data-sheet=d1]').click();
  }

  await schoolSettings.click();
  await updatePlatformSettings({title:'가상 동시 설정 A'});
  const disabled=responseFor(admin,'saveSettings');
  await access.uncheck();
  const disabledReply=await disabled;
  assert.equal(disabledReply.status(),200);
  assert.equal(disabledReply.request().postDataJSON().settings.title,'가상 동시 설정 A');
  await adminFrame.locator('#toast').filter({hasText:'교사 사용 허용 설정을 저장했습니다.'}).waitFor();
  assert(!await access.isChecked());
  assert.equal((await h.api('/workspace','GET',{},teacherCookie)).code,'COURSE_CLOSED');

  // An open teacher workbook still uses the existing server refusal when requesting another sheet.
  const closed=responseFor(blocked,'courseWorkspace');
  await blockedFrame.locator('[data-sheet=d2]').click();
  assert.equal((await (await closed).json()).code,'COURSE_CLOSED');
  const closedDialog=blocked.locator('#modal:open');
  await closedDialog.getByRole('heading',{name:'시수배당표'}).waitFor();
  await closedDialog.getByRole('button',{name:'확인',exact:true}).click();
  await savePlatformSettings(admin,false);
  assert(await admin.locator('#course-pane iframe').isHidden());
  await assertBridgeDenied(admin);
  await menu(admin,'hours');
  await access.waitFor();
  assert(!await access.isChecked());

  const conflict=async route=>{
    await updatePlatformSettings({title:'가상 동시 설정 B',courseAllocationTeachers:true});
    await route.continue();
  };
  const hostAccess=()=>admin.evaluate(()=>{
    const source=document.querySelector('#course-pane iframe').contentWindow;
    return window.getCourseTeacherAccess(source);
  });
  async function assertAccess(expected){
    await adminFrame.locator('#course-teacher-access:enabled').waitFor();
    assert.equal(await access.isChecked(),expected);
    assert(!await access.isDisabled());
    assert.equal(await hostAccess(),expected);
    const workspace=await h.api('/workspace','GET',{},teacherCookie);
    assert.equal(workspace.status,expected?200:403);
    if(!expected)assert.equal(workspace.code,'COURSE_CLOSED');
  }
  await admin.route(savePath,conflict,{times:1});
  const rejected=responseFor(admin,'saveSettings');
  await access.click();
  assert.equal((await (await rejected).json()).code,'CONFLICT');
  await adminFrame.locator('#toast.error').filter({hasText:'설정이 변경되어 최신 값을 표시했습니다.'}).waitFor();
  await assertAccess(true);
  await openWorkbook(blocked);
  await blockedFrame.locator('[data-sheet=d2]').click();
  await blockedFrame.locator('.teacher-row[data-teacher=teacher-d2]').first().waitFor();

  async function commitBeforeConflict(route){
    const committed=await route.fetch();
    assert.equal(committed.status(),200);
    await route.fulfill({response:committed,status:409,json:{ok:false,code:'SAVED_REFRESH_REQUIRED',error:'저장 후 다시 조회하세요.'}});
  }
  async function saveWithCommittedConflict(){
    await admin.route(savePath,commitBeforeConflict,{times:1});
    const response=responseFor(admin,'saveSettings');
    await access.click();
    const saved=await response;
    assert.equal(saved.status(),409);
    assert.equal((await saved.json()).code,'SAVED_REFRESH_REQUIRED');
    assert.equal(saved.request().postDataJSON().settings.title,'가상 동시 설정 B');
  }
  for(const expected of [false,true]){
    await saveWithCommittedConflict();
    await adminFrame.locator('#toast.show:not(.error)').filter({hasText:'현재 교사 사용 허용 설정을 확인했습니다.'}).waitFor();
    await assertAccess(expected);
  }
  let reads=0;
  const settingsPath='**/api/adminSettings';
  const failRefresh=route=>++reads===1?route.continue():route.fulfill({status:503,json:{ok:false,error:'가상 조회 실패'}});
  await admin.route(settingsPath,failRefresh);
  try{
    await saveWithCommittedConflict();
    const status=adminFrame.locator('#course-teacher-access-status');
    await status.filter({hasText:'교사 사용 허용 설정을 확인하려면 새로고침하세요.'}).waitFor();
    assert.equal(reads,2);
    assert(await access.isDisabled());
    assert(await access.evaluate(input=>input.indeterminate));
    assert.equal((await h.api('/workspace','GET',{},teacherCookie)).code,'COURSE_CLOSED');
    await adminFrame.getByRole('button',{name:'배당표',exact:true}).click();
    await schoolSettings.click();
    assert(await status.isVisible());
    assert(await access.isDisabled());
    assert(await access.evaluate(input=>input.indeterminate));
  }finally{await admin.unroute(settingsPath,failRefresh);}
  assert.deepEqual(errors,[]);
  console.log('PASS 진입 안내 저장·백업·학교 설정 UI, 교사 모달·초점·오늘 숨기기·날짜/내용 재표시·저장소 차단, 제출/확정 잠금');
  console.log('PASS 브리지 발신자·세션 제한, 커밋 전 충돌 및 커밋 후 양방향 409의 실제 값 반영, 재조회 실패 시 비활성화');
}finally{await browser?.close();await h.close();}
