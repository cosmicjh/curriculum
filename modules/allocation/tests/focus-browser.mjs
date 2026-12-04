import {assertWindowed,chromiumChannel,disableFullscreen,resizeViewport} from '../../../tests/browser-viewport.mjs';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright';
import {clickMenu} from '../../../tests/navigation-helper.mjs';
import {createHarness} from './harness.mjs';
import {demoState} from './fixtures/demo.js';
import {scaleState} from './fixtures/scale.js';
import {blankFormModel,blankFormSvg,currentFormModel,currentFormSvg,formReferences} from '../shared/print.js';
import * as C from '../shared/domain.js';
import '../../../scripts/build.mjs';

const dir='test-results/allocation-focus';
const printDir='test-results/allocation-print-excel';
await Promise.all([dir,printDir].map(path=>mkdir(path,{recursive:true})));
const {XLSX}=runInNewContext(await readFile('assets/xlsx.full.min.js','utf8')+'\n;({XLSX})');
const h=await createHarness();
let browser;
const errors=[];
const longCourse='가상 학교의 매우 긴 교과목명 교과목명 교과목명';
const request='가상 요청 <검토>\n두 번째 줄 & 확인';
try{
  const admin=await h.login(true);
  const {data}=await h.api('/workspace','GET',{},admin);
  const part=data.parts[0];
  part.courses[0].name=longCourse;
  part.teachers.push({...part.teachers[0],id:'virtual-focus-teacher',name:'가상교사3',rows:[]});
  assert((await h.api('/sheets/d1','PUT',{part,revision:data.revisions.d1,globalRevision:data.globalRevision,operationId:crypto.randomUUID()},admin)).ok);

  for(const status of ['submitted','locked']){
    const {data}=await h.api('/workspace?departmentId=d2','GET',undefined,admin);
    const sheet=data.parts[0];sheet.department.status=status;
    assert((await h.api('/sheets/d2','PUT',{part:sheet,revision:data.revisions.d2,globalRevision:data.globalRevision,operationId:crypto.randomUUID()},admin)).ok);
  }

  const origin=await h.listen();
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  const fullscreen=(page,active)=>page.waitForFunction(active=>
    Boolean(document.fullscreenElement)===active&&document.body.classList.contains('course-focus')===active,active);
  const menu=(page,tab)=>clickMenu(page,page.locator('#sidebar [data-tab="'+tab+'"]'));
  const paneSelector='#course-pane iframe:not([hidden])';
  const action=(frame,name)=>frame.locator('[data-action="'+name+'"]');
  const saved=(frame,label='저장됨')=>frame.locator('.header-save').filter({hasText:label}).waitFor();
  async function login(role,blocked=false){
    const context=await browser.newContext({viewport:{width:1920,height:1080},screen:{width:1920,height:1080}});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    if(blocked)await context.addInitScript(()=>{
      if(window===window.top)Element.prototype.requestFullscreen=()=>Promise.reject(new Error('Fullscreen denied in fixture'));
    });
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/'+role+'.html');
    await signIn(page);
    await menu(page,'hours');
    const pane=page.locator(paneSelector);
    await pane.waitFor();
    const frame=await (await pane.elementHandle()).contentFrame();
    await frame.locator('#department-request').waitFor();
    return {page,frame};
  }
  async function signIn(page){
    await page.locator('#password').fill('1234');
    await page.getByRole('button',{name:'로그인',exact:true}).click();
  }
  async function geometry(page,frame,admin){
    await fullscreen(page,true);
    assert(await page.locator('.topbar').isHidden());
    assert(await page.locator('#sidebar').isHidden());
    assert(await page.locator('#app').isHidden());
    const pane=await page.locator('#course-pane').boundingBox();
    assert.deepEqual(pane,{x:0,y:0,width:1920,height:1080});
    const layout=await frame.evaluate(()=>{
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      const first=rect('.plan-table .sticky-teacher'),second=rect('.plan-table .sticky-subject');
      const name=rect('.teacher-identity input'),handle=rect('.teacher-identity .row-drag-handle');
      const classWidth=rect('.plan-table col.class-width').width;
      const teacherSection=rect('.sheet-scroll'),request=rect('#department-request');
      const courseSelect=rect('.teacher-course-control:has([data-action=new-teacher-subject]):has(.course-delete) select');
      return {toolbar:rect('.plan-table thead').top,frozen:second.right-first.left,classWidth,courseSelectWidth:courseSelect.width,
        sameLine:handle.right<=name.left&&Math.abs((handle.top+handle.bottom)-(name.top+name.bottom))<2,
        addLast:[...document.querySelectorAll('[data-action=new-teacher-subject]')].every(button=>
          button.closest('td')?.matches('.teacher-subject-cell')&&
          button.closest('tr').nextElementSibling?.dataset.teacher!==button.dataset.id),
        requestBelow:request.top>=teacherSection.bottom,requestRight:request.right};
    });
    assert(layout.toolbar<=48,JSON.stringify(layout));
    assert.equal(layout.classWidth,36);
    if(admin)assert.equal(layout.frozen,316);
    else{
      assert(layout.frozen<=230,JSON.stringify(layout));
      assert(layout.courseSelectWidth>55,JSON.stringify(layout));
    }
    const add=frame.getByRole('button',{name:'가상교사1 과목 추가',exact:true});
    assert.equal(await add.textContent(),'+');
    assert.equal(await add.getAttribute('title'),'가상교사1 과목 추가');
    assert(layout.sameLine);assert(layout.addLast);assert(layout.requestBelow);assert(layout.requestRight<=1920);
    for(const selector of ['[data-action=new-teacher]','[data-action=delete-teacher]','[data-edit=teacher-lead]']){
      assert.equal((await frame.locator(selector).count())>0,admin);
    }
    assert.equal(await frame.locator('.platform-term').count(),0);
    console.log((admin?'관리자':'교사')+' 1920×1080: 표 위 '+layout.toolbar+'px · 왼쪽 두 열 '+layout.frozen+'px · 담당 과목 선택란 '+layout.courseSelectWidth+'px');
  }
  const manager=await login('admin');
  await geometry(manager.page,manager.frame,true);
  const dataMenu=action(manager.frame,'data-menu'),menuItems=manager.frame.getByRole('menuitem');
  const isFocused=locator=>locator.evaluate(button=>document.activeElement===button);
  await dataMenu.press('ArrowDown');
  assert.equal(await dataMenu.getAttribute('aria-expanded'),'true');
  assert.deepEqual(await menuItems.evaluateAll(items=>items.map(item=>item.dataset.action)),
    ['server-hours','hours-import','refresh','backup','restore','csv','timetable-transfer','timetable-sync','reset-data']);
  assert(await isFocused(menuItems.first()));
  await menuItems.first().press('ArrowDown');assert(await isFocused(menuItems.nth(1)));
  await menuItems.nth(1).press('End');assert(await isFocused(menuItems.last()));
  await menuItems.last().press('Home');assert(await isFocused(menuItems.first()));
  await menuItems.first().press('Escape');assert(await isFocused(dataMenu));
  assert.equal(await dataMenu.getAttribute('aria-expanded'),'false');
  await dataMenu.click();await manager.frame.locator('.sheet-overview').click();
  assert.equal(await dataMenu.getAttribute('aria-expanded'),'false');

  const playData=async(name)=>{await dataMenu.click();await action(manager.frame,name).click();};
  await playData('server-hours');
  await manager.frame.getByText('현재 학기에 전달된 분반배정 자료가 없습니다.',{exact:true}).waitFor();
  for(const name of ['timetable-sync','reset-data']){
    await playData(name);
    const dialog=manager.frame.locator('#dialog[open]');
    await dialog.waitFor();
    await dialog.locator('.dialog-head [data-action=close-dialog]').click();
  }
  for(const name of ['hours-import','restore']){
    const pendingFile=manager.page.waitForEvent('filechooser');
    await playData(name);
    assert(await pendingFile);
  }
  for(const name of ['backup','csv','timetable-transfer']){
    const pendingDownload=manager.page.waitForEvent('download');
    await playData(name);
    assert(await pendingDownload);
  }
  await playData('refresh');await saved(manager.frame);
  await fullscreen(manager.page,true);
  await manager.frame.locator('#toast.show').waitFor({state:'hidden'});
  await manager.page.screenshot({path:dir+'/admin-1920x1080.png'});
  console.log('PASS 관리자 전체화면·툴바·자료 메뉴 9개 동작과 키보드 조작');

  const allow=manager.frame.getByRole('checkbox',{name:'교사 작성 허용(전체 교과군)'});
  const managerRequest=manager.frame.getByLabel('요청사항',{exact:true});
  assert(await managerRequest.isEditable());
  const closedTeacher=await login('teacher');
  const closedRequest=closedTeacher.frame.getByLabel('요청사항',{exact:true});
  assert(!await closedRequest.isEditable());
  assert.equal(await closedRequest.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(236, 236, 236)');
  await closedTeacher.page.context().close();
  await allow.check();await saved(manager.frame,'저장 전');
  const pendingGlobal=manager.page.waitForResponse(r=>r.request().postDataJSON()?.path==='/global'&&r.request().postDataJSON()?.method==='PUT');
  await action(manager.frame,'save-sheet').click();assert((await pendingGlobal).ok());await saved(manager.frame);
  const teacher=await login('teacher');
  await geometry(teacher.page,teacher.frame,false);
  const course=teacher.frame.locator('.course-label').first();
  assert.deepEqual(await course.evaluate(el=>[el.title,getComputedStyle(el).textOverflow,el.scrollWidth>el.clientWidth]),[longCourse,'ellipsis',true]);
  const field=teacher.frame.getByLabel('요청사항',{exact:true});
  assert(await field.isEditable());assert.equal(await field.getAttribute('maxlength'),'2000');
  await field.fill(request);await saved(teacher.frame,'저장 전');
  const sheetSave=teacher.page.waitForResponse(r=>r.request().postDataJSON()?.path==='/sheets/d1');
  await action(teacher.frame,'save-sheet').click();assert((await sheetSave).ok());await saved(teacher.frame);
  await teacher.frame.locator('#toast.show').waitFor({state:'hidden'});
  await teacher.page.screenshot({path:dir+'/teacher-1920x1080.png'});
  const pendingExcel=teacher.page.waitForEvent('download');
  await action(teacher.frame,'save-excel').click();
  await (await pendingExcel).saveAs(dir+'/request-sample.xlsx');
  const workbook=XLSX.read(await readFile(dir+'/request-sample.xlsx'),{type:'buffer'});
  const rows=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]],{header:1}).flat();
  const requestRow=rows.indexOf('요청사항');
  assert(requestRow>=0);
  assert.equal(rows[requestRow+1],request);
  await action(teacher.frame,'fullscreen').click();
  await fullscreen(teacher.page,false);
  await assertWindowed(teacher.page);
  await teacher.frame.evaluate(()=>{window.testPrint=0;window.print=()=>window.testPrint++;});
  await action(teacher.frame,'print-current').click();await teacher.frame.waitForFunction(()=>window.testPrint===1);
  const svg=teacher.frame.locator('#print-root svg');
  const printTitle='가상국어 교과 시수배당표';
  assert.equal(await svg.locator('title').textContent(),printTitle);
  assert.match(await svg.textContent(),/요청사항.*가상 요청 <검토>.*두 번째 줄 & 확인/s);
  await writeFile(dir+'/request-print.svg',await svg.evaluate(el=>el.outerHTML));

  await action(teacher.frame,'print-form').click();await teacher.frame.waitForFunction(()=>window.testPrint===2);
  assert.equal(await svg.locator('title').textContent(),printTitle);
  assert.match(await svg.textContent(),/요청사항/);
  assert.doesNotMatch(await svg.textContent(),/참고사항|가상 요청|두 번째 줄/);
  const blankBox=svg.locator('rect[stroke="#444"]');
  assert.equal(await blankBox.count(),1);
  assert(Number(await blankBox.getAttribute('height'))>=56+2*30);

  const fixture=demoState();
  fixture.departments[0].request='가상 <검토> & 확인\u0000\u0001\u000b\uD800\uFFFE😀';
  const xmlSvg=currentFormSvg(fixture,'d1');
  const parsed=await teacher.frame.evaluate(markup=>{
    const doc=new DOMParser().parseFromString(markup,'image/svg+xml');
    return {error:doc.querySelector('parsererror')?.textContent,root:doc.documentElement.localName,text:doc.documentElement.textContent};
  },xmlSvg);
  assert.equal(parsed.error,undefined);
  assert.equal(parsed.root,'svg');
  assert.match(parsed.text,/요청사항.*가상 <검토> & 확인😀/s);

  const longRequest=Array.from({length:50},(_,index)=>'가상 확인 항목 '+(index+1)).join('\n');
  await field.fill(longRequest);
  await action(teacher.frame,'print-current').click();await teacher.frame.waitForFunction(()=>window.testPrint===3);
  assert.equal(await svg.count(),1);
  assert.match(await svg.textContent(),/현재 입력본 · 미저장 내용 포함.*가상 확인 항목 50/s);
  assert.equal(await svg.locator('text').filter({hasText:/가상 확인 항목/}).count(),50);

  const stress=scaleState(2);
  stress.departments[0].request=longRequest;
  for(const group of stress.groups.filter(group=>group.courseId.startsWith('d1-'))){
    C.rebuildGroup(stress,group.id,2,2);
  }
  C.assertState(stress);
  const preview=await teacher.page.context().newPage();
  try{
    await disableFullscreen(preview);
    await preview.goto('about:blank');
    await assertWindowed(preview);
    assert.equal(await preview.evaluate(()=>document.fullscreenEnabled),false);
    const fonts=`<link rel="stylesheet" href="${origin}/assets/font.css">`;
    fixture.departments[0].request='W'.repeat(400);
    await preview.setContent(fonts+currentFormSvg(fixture,'d1'));
    await preview.evaluate(async()=>{await document.fonts.ready;});
    const wideLines=await preview.locator('svg text').filter({hasText:/^W+$/}).evaluateAll(lines=>lines.map(line=>{
      const box=line.getBBox();
      return {text:line.textContent,right:box.x+box.width};
    }));
    assert.equal(wideLines.map(line=>line.text).join(''),fixture.departments[0].request);
    assert(wideLines.every(line=>line.right<=2810));
    const css=(await Promise.all(['assets/ui.css','modules/allocation/app/workbook.css'].map(path=>readFile(path,'utf8')))).join('\n');
    await preview.emulateMedia({media:'print'});
    const cases=[
      {mode:'regular-blank',markup:blankFormSvg(fixture,'d1'),model:blankFormModel(fixture,'d1')},
      {mode:'blank',markup:blankFormSvg(stress,'d1'),model:blankFormModel(stress,'d1')},
      {mode:'current',markup:currentFormSvg(stress,'d1',true),model:currentFormModel(stress,'d1',true)}
    ];
    for(const {mode,markup,model} of cases){
      const content=await preview.evaluate(markup=>{
        const doc=new DOMParser().parseFromString(markup,'image/svg+xml');
        return {error:doc.querySelector('parsererror')?.textContent,title:doc.querySelector('title')?.textContent,
          lines:[...doc.querySelectorAll('text')].map(text=>text.textContent),
          bottom:Number(doc.documentElement.getAttribute('data-content-bottom'))};
      },markup);
      assert.equal(content.error,undefined);
      assert.equal(content.title,model.department+' 교과 시수배당표');
      assert(content.lines.includes(content.title));
      assert(content.bottom>0&&content.bottom<=1900);
      const referenceRow=content.lines.indexOf('참고사항'),requestRow=content.lines.indexOf('요청사항');
      assert(requestRow>=0);
      if(mode==='regular-blank')assert.equal(referenceRow,-1);
      else{
        assert(referenceRow>=0&&requestRow-referenceRow>8);
        assert.equal(content.lines.slice(referenceRow+1,requestRow).join(''),formReferences(model).join(''));
      }
      assert.deepEqual(content.lines.slice(requestRow+1),mode==='current'?longRequest.split('\n'):[]);
      const sample=mode!=='regular-blank';
      if(sample)await writeFile(printDir+'/'+mode+'.svg',markup);
      await preview.setContent('<!doctype html><meta charset="utf-8">'+fonts+'<style>'+css+'</style><div id="print-root">'+markup+'</div>');
      await preview.evaluate(async()=>{await document.fonts.ready;});
      const geometry=await preview.locator('#print-root svg').evaluate(sheet=>{
        const outline=sheet.querySelector('.print-table-outline');
        const widthRatio=outline.getBoundingClientRect().width/sheet.getBoundingClientRect().width;
        const sizes=[...sheet.querySelectorAll('text')].map(text=>Number(text.getAttribute('font-size')));
        return {widthRatio,minPointSize:Math.min(...sizes)*0.1*72/25.4};
      });
      assert(geometry.widthRatio>=0.95,mode+' table width');
      if(mode==='current'){
        assert(geometry.minPointSize>0,mode+' minimum type size');
        const requestColumns=await preview.locator('svg text').filter({hasText:/^가상 확인 항목 \d+$/})
          .evaluateAll(lines=>new Set(lines.map(line=>line.getAttribute('x'))).size);
        assert(requestColumns>=2);
      }
      const pdf=await preview.pdf({path:sample?printDir+'/'+mode+'.pdf':undefined,preferCSSPageSize:true,printBackground:true});
      const raw=pdf.toString('latin1');
      assert.equal((raw.match(/\/Type\s*\/Page\b/g)||[]).length,1,mode);
      const box=/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(raw);
      assert(box&&Math.abs(Number(box[1])-842)<1&&Math.abs(Number(box[2])-595)<1,mode+' A4 landscape');
      console.log(`PASS ${mode} A4 가로 1페이지 · 표 폭 ${(geometry.widthRatio*100).toFixed(1)}% · 최소 글자 ${geometry.minPointSize.toFixed(2)}pt`);
    }
    console.log('PASS 참고사항 다수와 요청사항 50줄: 두 인쇄 A4 가로 각 1페이지 · SVG XML 파싱');
  }finally{await preview.close();}
  await field.fill(request);
  await teacher.page.reload();
  await fullscreen(teacher.page,false);
  await menu(teacher.page,'hours');
  await teacher.page.frameLocator(paneSelector).getByLabel('요청사항',{exact:true}).waitFor();
  assert.equal(await teacher.page.frameLocator(paneSelector).getByLabel('요청사항',{exact:true}).inputValue(),request);
  const reopenedTeacherPane=teacher.page.frameLocator(paneSelector);
  await reopenedTeacherPane.locator('[data-sheet=d2]').click();
  await reopenedTeacherPane.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
  assert(!await reopenedTeacherPane.locator('#department-request').isEditable());
  await allow.uncheck();await action(manager.frame,'save-sheet').click();await saved(manager.frame);
  const again=await login('teacher');
  const againRequest=again.frame.getByLabel('요청사항',{exact:true});
  assert.equal(await againRequest.inputValue(),request);assert(!await againRequest.isEditable());
  console.log('PASS 교사 허용 전환·요청사항 저장과 재조회·엑셀·인쇄·230px 이하 열');

  await action(again.frame,'fullscreen').click();
  await fullscreen(again.page,false);
  await action(again.frame,'fullscreen').click();
  await fullscreen(again.page,true);
  await again.page.keyboard.press('Escape');
  await fullscreen(again.page,false);
  await action(again.frame,'fullscreen').click();
  await fullscreen(again.page,true);
  // Activate the existing host navigation while its controls are concealed.
  await again.page.locator('#sidebar [data-tab=timetable]').evaluate(button=>button.click());
  await fullscreen(again.page,false);
  assert(await again.page.locator('#course-pane').isHidden());
  await menu(again.page,'hours');await fullscreen(again.page,true);
  await again.page.locator('[data-action=logout]').evaluate(button=>button.click());
  await again.page.locator('#login-role').waitFor();
  await fullscreen(again.page,false);
  assert(await again.page.locator('#course-pane').isHidden());

  await fullscreen(manager.page,true);
  const managerPane=manager.page.locator(paneSelector);
  await managerPane.evaluate(el=>{window.fixtureCourseFrame=el;});
  await managerRequest.fill('가상 세션 만료 초안');
  await saved(manager.frame,'저장 전');
  await h.sql("DELETE FROM sessions WHERE role='admin'");
  const expired=manager.page.waitForResponse(r=>r.request().postDataJSON()?.path==='/sheets/d1'&&r.status()===401);
  await action(manager.frame,'save-sheet').click();await expired;
  await manager.page.locator('#password').waitFor();
  await fullscreen(manager.page,false);
  assert(await manager.page.locator('#course-pane').isHidden());
  await signIn(manager.page);await managerPane.waitFor();
  assert(await managerPane.evaluate(el=>el===window.fixtureCourseFrame));
  assert.equal(await managerRequest.inputValue(),'가상 세션 만료 초안');
  await manager.page.getByText('이전 세션의 미저장 입력을 복원했습니다',{exact:true}).waitFor();
  await saved(manager.frame,'저장 전');
  console.log('PASS 전체화면 버튼·Esc·메뉴 이동·로그아웃·로그인 만료 및 같은 iframe 복원');

  const fallback=await login('teacher',true);
  await fullscreen(fallback.page,false);
  await action(fallback.frame,'fullscreen').waitFor({state:'hidden'});
  await resizeViewport(fallback.page,{width:390,height:844});
  await fallback.frame.waitForFunction(()=>innerWidth===390);
  const mobile=await fallback.frame.evaluate(()=>{
    const visible=el=>el.checkVisibility()&&el.getBoundingClientRect().width>0;
    const sheet=document.querySelector('.sheet-scroll'),field=document.querySelector('#department-request');
    const left=field.getBoundingClientRect().left;
    sheet.scrollLeft=sheet.scrollWidth;
    const independent=sheet.scrollLeft>0&&left===field.getBoundingClientRect().left;
    sheet.scrollLeft=0;
    return {width:document.documentElement.scrollWidth,independent,controls:[...document.querySelectorAll('button')].filter(visible).every(button=>{
      const style=getComputedStyle(button);
      return button.getBoundingClientRect().height>=44&&style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.borderWidth==='0px';
    })};
  });
  assert.deepEqual(mobile,{width:390,independent:true,controls:true});
  assert.equal(await fallback.page.evaluate(()=>document.documentElement.scrollWidth),390);
  await fallback.page.locator('#sidebar').waitFor({state:'hidden'});
  await fallback.page.screenshot({path:dir+'/teacher-390.png',fullPage:true,animations:'disabled'});
  assert.deepEqual(errors,[]);
  console.log('PASS Fullscreen API 거부 안전 처리 및 390px 화면·버튼 규칙');
}finally{
  await browser?.close();
  await h.close();
}
