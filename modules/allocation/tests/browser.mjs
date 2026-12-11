import {chromiumChannel,disableFullscreen,resizeViewport} from '../../../tests/browser-viewport.mjs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createHarness} from './harness.mjs';
import {hoursFixture} from './fixtures/demo.js';
import {checkUi} from './ui-contract.mjs';
import '../../../scripts/build.mjs';
import {clickMenu} from '../../../tests/navigation-helper.mjs';

if(process.argv.includes('--hour-limits')){
  await import('./hour-limits-browser.mjs');
  process.exit(0);
}

const artifactDirectory='test-results/allocation-workbook';
const {XLSX}=runInNewContext(await readFile('assets/xlsx.full.min.js','utf8')+'\n;({XLSX})');
await mkdir(artifactDirectory,{recursive:true});
const h=await createHarness();let browser;
const revision=async()=>(await h.sql("SELECT revision FROM ca_sheets WHERE id='d1'")).results[0].revision;
const sheetSave=request=>request.url().endsWith('/api/courseWorkspace')&&request.postDataJSON()?.path==='/sheets/d1'&&request.postDataJSON()?.method==='PUT';
const workspaceRequest=(request,match)=>request.url().endsWith('/api/courseWorkspace')&&request.postDataJSON()?.path==='/workspace'&&match(request.postDataJSON().data);
const courseApi='**/api/courseWorkspace';
const writable='rgb(255, 255, 255)',readOnly='rgb(236, 236, 236)',unavailable='rgb(214, 214, 214)';
const background=locator=>locator.evaluate(element=>getComputedStyle(element).backgroundColor);
const luminance=color=>color.match(/\d+/g).map(channel=>{
  const value=Number(channel)/255;
  return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;
}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
const contrast=(light,dark)=>(luminance(light)+0.05)/(luminance(dark)+0.05);
const steps=[],errors=[];
async function step(name,fn){const start=performance.now();await fn();steps.push({name,ms:Math.round(performance.now()-start)});console.log('PASS '+name);}
try{
  const url=await h.listen();
  const configureRoutes=async context=>{
    await disableFullscreen(context);
    await context.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
  };
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  const context=await browser.newContext({hasTouch:true,viewport:{width:1440,height:1000}}),page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await configureRoutes(context);
  let frame;
  const button=action=>frame.locator('[data-action="'+action+'"]');
  const excel=()=>button('save-excel');
  const dataAction=async action=>{await button('data-menu').click();await button(action).click();};
  const planCell=()=>frame.locator('.plan-cell[data-plan-column="2A"]').first();
  const assignment=()=>frame.locator('[data-edit=allocation][data-section=section-d1]');
  const assignmentCells=()=>frame.locator('.assignment-cell').filter({has:assignment()});
  const readDownload=async (download,file,name)=>{
    assert.equal(download.suggestedFilename(),name);
    const path=artifactDirectory+'/'+file;
    await download.saveAs(path);
    return XLSX.read(await readFile(path),{type:'buffer'});
  };
  const downloadExcel=async (file,name)=>{
    const pending=page.waitForEvent('download');
    await excel().click();
    return readDownload(await pending,file,name);
  };
  const pauseWorkspace=async field=>{
    await page.evaluate(field=>{
      const original=window.courseAllocationRequest;
      let resume;
      const paused=new Promise(resolve=>{resume=resolve;});
      window.courseAllocationRequest=async (...args)=>{
        if(args[1]==='/workspace'&&args[3]?.[field])await paused;
        return original(...args);
      };
      window.resumeWorkspace=()=>{window.courseAllocationRequest=original;resume();};
    },field);
    return ()=>page.evaluate(()=>window.resumeWorkspace());
  };
  const submit=label=>frame.locator('#dialog button[type=submit]').filter({hasText:label}).click();
  const save=async()=>{const response=page.waitForResponse(r=>sheetSave(r.request()));await button('save-sheet').click();assert.equal((await response).status(),200);await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장됨');};
  const workbook=async target=>{
    const iframe=target.locator('#course-pane iframe:visible');
    await iframe.waitFor();
    const documentFrame=await (await iframe.elementHandle()).contentFrame();
    await documentFrame.locator('[data-edit=teacher-name]').first().waitFor();
    return documentFrame;
  };
  const login=async(target,role)=>{
    await target.locator('#login-role').selectOption(role);
    await target.locator('#password').fill('1234');
    await target.getByRole('button',{name:'로그인',exact:true}).click();
    await clickMenu(target,target.locator('#sidebar [data-tab=hours]'));
    return workbook(target);
  };
  const admin=await h.login(true);
  async function changeRoster(edit){
    const {data}=await h.api('/workspace','GET',{},admin);
    const part=data.parts[0];
    edit(part.teachers);
    const result=await h.api('/sheets/d1','PUT',{part,revision:data.revisions.d1,globalRevision:data.globalRevision,operationId:crypto.randomUUID()},admin);
    assert(result.ok,result.error);
  }
  await changeRoster(teachers=>teachers.push({id:'virtual-shading-teacher',deptId:'d1',name:'',targetHours:null,rows:[]}));
  await step('접속 및 기존 배당표 표시',async()=>{await page.goto(url);frame=await login(page,"teacher");await page.screenshot({path:artifactDirectory+'/01-workbook.png',fullPage:true});assert.equal(await frame.locator('.plan-table').count(),1);assert.equal(await frame.locator('.teacher-table').count(),1);await checkUi(page,'sheet',artifactDirectory,frame);});
  await step('입력 모드의 칸 명암·즉시 갱신과 미저장 엑셀 다운로드',async()=>{
    assert.equal(await excel().innerText(),'엑셀 저장');
    assert.equal(await frame.getByRole('button',{name:'전체 엑셀 저장',exact:true}).count(),0);
    assert.equal(await button('new-teacher').count(),0);
    assert.equal(await button('delete-teacher').count(),0);
    assert.equal(await frame.locator('[data-edit=teacher-lead]').count(),0);
    await frame.locator('.teacher-row[data-teacher=virtual-shading-teacher] [data-edit=teacher-course]').selectOption('course-d1');
    const allocated=assignment().first(),next=assignment().last(),cells=assignmentCells();
    assert.equal(await cells.count(),2);
    assert.equal(await background(planCell()),readOnly);
    assert.equal(await background(cells.first()),writable);
    assert.equal(await background(cells.last()),readOnly);
    assert.equal(await next.isEnabled(),true);
    assert.equal(await background(frame.locator('.plan-row .inactive-cell').first()),unavailable);
    assert.equal(await background(frame.locator('.teacher-row .unopened-cell').first()),unavailable);
    assert.equal(await background(frame.locator('.teacher-sum').first()),readOnly);
    assert.ok(luminance(writable)-luminance(unavailable)>=0.25);
    for(const input of [planCell().locator('input'),allocated,next]){
      const color=await input.evaluate(element=>getComputedStyle(element).color);
      assert.ok(contrast(await background(input.locator('..')),color)>=4.5);
    }
    await allocated.focus();
    assert.equal(await cells.first().evaluate(cell=>cell.classList.contains('active-cell')),true);
    assert.equal(await background(cells.first()),writable);
    assert.equal(await background(planCell()),readOnly);
    await allocated.press('Escape');
    assert.equal(await frame.locator('.active-cell,.active-plan-cell').count(),0);
    assert.equal(await background(cells.first()),writable);
    await allocated.fill('2');await allocated.press('Enter');
    assert.equal(await background(cells.last()),writable);
    await allocated.fill('3');await allocated.press('Enter');
    assert.equal(await background(cells.last()),readOnly);
    await frame.locator('[data-view=sheet]').click();
    await page.screenshot({path:artifactDirectory+'/shading-teacher.png',fullPage:true,animations:'disabled'});

    const downloads=[];
    const record=download=>downloads.push(download);
    page.on('download',record);
    await allocated.fill('4');await excel().click();
    assert.match(await frame.locator('#toast').innerText(),/입력값을 확인한 뒤 엑셀/);
    assert.equal(downloads.length,0);
    page.off('download',record);
    await allocated.fill('2');
    const book=await downloadExcel('teacher.xlsx','시수배당_2026_1학기_가상국어.xlsx');
    assert.deepEqual(Array.from(book.SheetNames),['가상국어']);
    assert.match(book.Sheets['가상국어'].A2.v,/미저장 내용 포함/);
    assert.equal(book.Sheets['가상국어'].I11.v,2);
    assert.equal(await allocated.inputValue(),'2');
    await allocated.fill('3');await allocated.press('Enter');
    await button('remove-teacher-course').last().click();
    assert.equal(await assignment().count(),1);

    const resume=await pauseWorkspace('departmentId');
    try{
      await frame.locator('[data-sheet=d2]').click();
      await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='자료 조회 중');
      assert.equal(await excel().isDisabled(),true);
      assert.equal(await background(cells.first()),writable);
      assert.equal(await background(planCell()),readOnly);
    }finally{await resume();}
    await frame.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
    assert.equal(await excel().isEnabled(),true);
    await frame.locator('[data-sheet=d1]').click();
  });
  await changeRoster(teachers=>teachers.pop());
  await page.reload();await clickMenu(page,page.locator('#sidebar [data-tab=hours]'));frame=await workbook(page);
  const otherContext=await browser.newContext(),other=await otherContext.newPage();
  await configureRoutes(otherContext);await other.goto(url);const otherFrame=await login(other,"teacher");
  await step('교사 편집·저장 및 충돌 시 로컬 입력 보존',async()=>{
    await frame.locator('[data-edit=teacher-name]').first().fill('가상브라우저교사');await frame.locator('[data-edit=teacher-name]').first().press('Tab');
    const add=frame.getByRole('button',{name:'가상브라우저교사 과목 추가',exact:true});
    assert.equal(await add.getAttribute('title'),'가상브라우저교사 과목 추가');await save();
    await otherFrame.locator('[data-edit=teacher-name]').first().fill('가상충돌보존');await otherFrame.locator('[data-edit=teacher-name]').first().press('Tab');
    const pending=other.waitForResponse(r=>sheetSave(r.request()));await otherFrame.locator('[data-action=save-sheet]').click();assert.equal((await pending).status(),409);assert.equal(await otherFrame.locator('[data-edit=teacher-name]').first().inputValue(),'가상충돌보존');
    await otherContext.close();
  });
  await step('교과군 전환 및 저장본 재조회',async()=>{await frame.locator('[data-sheet=d2]').click();await frame.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();await frame.locator('[data-sheet=d1]').click();assert.equal(await frame.locator('[data-edit=teacher-name]').first().inputValue(),'가상브라우저교사');await page.reload();await clickMenu(page,page.locator('#sidebar [data-tab=hours]'));frame=await workbook(page);assert.equal(await frame.locator('[data-edit=teacher-name]').first().inputValue(),'가상브라우저교사');});
  await step('입력 모드의 과목 추가 버튼은 저장·교과군 전환 뒤에도 표시되고 관리자 탭 편집은 잠긴다',async()=>{
    await button('new-teacher-subject').click();await save();
    const otherTab=frame.locator('[data-sheet=d2]');
    await otherTab.dblclick();await frame.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
    await otherTab.press('Alt+ArrowLeft');await otherTab.press('F2');
    assert.deepEqual(await frame.locator('[data-sheet]').evaluateAll(tabs=>tabs.map(t=>t.dataset.sheet)),['d1','d2']);
    assert.equal(await frame.locator('.department-name-input,[data-department-edit]').count(),0);
    assert.equal(await button('delete-dept').count(),0);assert(await button('new-teacher-subject').isVisible());
    await frame.locator('[data-sheet=d1]').click();
  });
  await step('저장 응답 유실 후 같은 작업 ID로 안전하게 재시도',async()=>{
    const before=await revision();
    let firstId;let finish;const failed=new Promise(resolve=>finish=resolve);
    let resume;const saving=new Promise(resolve=>{resume=resolve;});
    await page.route('**/api/courseWorkspace',async route=>{
      if(!sheetSave(route.request()))return route.fallback();
      firstId=route.request().postDataJSON().data.operationId;
      const response=await route.fetch();assert.equal(response.status(),200);await saving;await route.abort();finish();
    });
    try{
      await frame.locator('[data-edit=teacher-name]').first().fill('가상재시도교사');await frame.locator('[data-edit=teacher-name]').first().press('Tab');await button('save-sheet').click();
      await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장 중');
      assert.equal(await excel().isDisabled(),true);
      assert.equal(await background(planCell()),readOnly);
      assert.equal(await background(assignmentCells().first()),writable);
    }finally{resume();}
    await failed;
    await frame.waitForFunction(()=>!document.querySelector('[data-action=save-sheet]').disabled);await page.unroute('**/api/courseWorkspace');
    const request=page.waitForRequest(sheetSave);await save();assert.equal((await request).postDataJSON().data.operationId,firstId);
    assert.equal(await revision(),before+1);
  });
  const serverStatus=async id=>(await h.sql("SELECT json_extract(payload,'$.department.status') AS status FROM ca_sheets WHERE id='"+id+"'")).results[0].status;
  const waitForSaved=()=>frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장됨');
  const assertStatusSaved=async(id,status)=>{
    await waitForSaved();
    assert.equal(await serverStatus(id),status);
  };
  await step('교사 제출·관리자 확정·입력 재개 자동 저장',async()=>{
    await frame.locator('[data-view=validation]').click();await checkUi(page,'validation',artifactDirectory,frame);
    await button('submit').click();
    await frame.getByRole('dialog',{name:'배당표 제출',exact:true}).waitFor();
    await checkUi(page,'dialog',artifactDirectory,frame);
    await submit('제출');await assertStatusSaved('d1','submitted');
    await frame.locator('[data-view=sheet]').click();
    assert.equal(await background(planCell()),readOnly);
    assert.equal(await background(assignmentCells().first()),readOnly);
    await page.locator('[data-action=logout]').click();frame=await login(page,'admin');
    assert.equal(await frame.locator('input[type=password]').count(),0);
    assert.equal(await background(planCell()),readOnly);
    assert.equal(await background(assignmentCells().first()),readOnly);
    await checkUi(page,'admin-sheet',artifactDirectory,frame);
    await frame.locator('[data-view=validation]').click();await button('approve').click();await assertStatusSaved('d1','locked');
    await frame.locator('[data-view=sheet]').click();
    assert.equal(await background(planCell()),readOnly);
    assert.equal(await background(assignmentCells().first()),readOnly);
    await frame.locator('[data-view=validation]').click();await button('reopen').click();await assertStatusSaved('d1','draft');await frame.locator('[data-view=sheet]').click();
  });
  await step('관리자 모드의 칸 명암과 미조회 교과군·탭 순서를 포함한 엑셀',async()=>{
    assert.equal(await excel().innerText(),'전체 엑셀 저장');
    assert.equal(await frame.getByRole('button',{name:'엑셀 저장',exact:true}).count(),0);
    assert.equal(await background(planCell()),writable);
    assert.equal(await background(assignmentCells().first()),writable);
    assert.equal(await background(frame.locator('.plan-row .inactive-cell').first()),unavailable);
    assert.equal(await background(frame.locator('.teacher-row .unopened-cell').first()),unavailable);
    assert.equal(await background(frame.locator('.plan-row .sum-cell').first()),readOnly);
    assert.equal(await background(frame.locator('.teacher-sum').first()),readOnly);
    await checkUi(page,'admin-draft',artifactDirectory,frame);

    const teacher=frame.locator('[data-edit=teacher-name]').first(),original=await teacher.inputValue();
    await teacher.fill('가상관리자초안');
    const fail=route=>workspaceRequest(route.request(),data=>data.all===true)?route.abort():route.fallback();
    await page.route(courseApi,fail);
    try{
      const failure=page.waitForEvent('requestfailed',{predicate:request=>workspaceRequest(request,data=>data.all===true)});
      await excel().click();await failure;
      await frame.locator('#toast.error').waitFor();
      assert.equal(await teacher.inputValue(),'가상관리자초안');
      assert.equal(await excel().isEnabled(),true);
    }finally{await page.unroute(courseApi,fail);}

    const resume=await pauseWorkspace('all');
    const pending=page.waitForEvent('download');
    try{
      await excel().click();
      await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='자료 조회 중');
      assert.equal(await excel().isDisabled(),true);
      assert.equal(await button('save-sheet').isDisabled(),true);
      assert.equal(await background(planCell()),writable);
    }finally{await resume();}
    const book=await readDownload(await pending,'admin.xlsx','시수배당_2026_1학기_전체.xlsx');
    assert.deepEqual(Array.from(book.SheetNames),await frame.locator('[data-sheet] span').allTextContents());
    assert.equal(book.Sheets['가상국어'].A11.v,'가상관리자초안');
    assert.match(book.Sheets['가상국어'].A2.v,/미저장 내용 포함/);
    assert.doesNotMatch(book.Sheets['가상수학'].A2.v,/미저장 내용 포함/);
    assert.equal(book.Sheets['가상수학'].A11.v,'가상교사2');
    assert.equal(book.Sheets['가상수학'].I11.v,3);

    const other=frame.locator('[data-sheet=d2]');
    await other.press('Alt+ArrowLeft');
    const reordered=await downloadExcel('admin-reordered.xlsx','시수배당_2026_1학기_전체.xlsx');
    assert.deepEqual(Array.from(reordered.SheetNames),['가상수학','가상국어']);
    for(const sheet of Object.values(reordered.Sheets))assert.match(sheet.A2.v,/미저장 내용 포함/);
    await other.press('Alt+ArrowRight');
    await teacher.fill(original);await teacher.press('Enter');
    assert.equal(await frame.locator('.header-save').innerText(),'저장됨');

    await button('configure-group').first().click();
    await frame.locator('#group-mode').selectOption('split');
    for(const index of [1,2]){
      await frame.locator('#group-use-'+index).check();
      await frame.locator('#group-hours-'+index).fill('2');
    }
    await submit('적용');
    assert.equal(await background(planCell()),writable);
    assert.match(await planCell().innerText(),/2A1·2A2/);
    assert.equal(await planCell().evaluate(cell=>getComputedStyle(cell,'::after').borderTopStyle),'solid');
    assert.equal(await background(frame.locator('.pending-cell')),writable);
    await button('resolve-pool').click();
    await frame.locator('[data-pool-section]').first().fill('1');
    await frame.locator('[data-pool-section]').last().fill('2');
    await submit('합계 확인 후 적용');
    assert.equal(await background(frame.locator('.teacher-table .large-cell')),writable);
    await frame.locator('#toast.show').waitFor({state:'detached'});
    await page.screenshot({path:artifactDirectory+'/shading-admin.png',fullPage:true,animations:'disabled'});
    await dataAction('refresh');await submit('확인');
    await assignment().first().waitFor();
  });
  await step('분반배정 JSON 가져오기·미리보기·저장',async()=>{
    await frame.locator('#hours-import-file').setInputFiles({name:'virtual-course-hours.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(hoursFixture()))});
    await frame.locator('#dialog [name=dept-0-0]').fill('가상국어');await submit('미리보기');await submit('확인 후 적용');await save();assert.ok((await frame.locator('.plan-table tbody').innerText()).includes('가상추가 과목'));
  });
  let backup;
  await step('JSON 백업 및 CSV 다운로드',async()=>{
    let event=page.waitForEvent('download');await dataAction('backup');let download=await event;backup=JSON.parse(await readFile(await download.path(),'utf8'));assert.equal(backup.schemaVersion,1);assert.equal(backup.departments.length,2);
    event=page.waitForEvent('download');await dataAction('csv');download=await event;assert.match(await readFile(await download.path(),'utf8'),/가상재시도교사/);
  });
  await step('JSON 백업 복원',async()=>{
    backup.teachers.find(t=>t.id==='teacher-d1').name='가상복원교사';delete backup.requestsOpen;for(const d of backup.departments)delete d.request;await frame.locator('#backup-file').setInputFiles({name:'virtual-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});await submit('확인');await save();assert.equal(await frame.locator('[data-edit=teacher-name]').first().inputValue(),'가상복원교사');
  });
  await step('현재 입력 내용·빈 양식 인쇄 SVG',async()=>{
    await frame.evaluate(()=>{
      window.__virtualPrintCount=0;window.__virtualExcelLocked=[];
      window.print=()=>{window.__virtualPrintCount++;window.__virtualExcelLocked.push(document.querySelector('[data-action=save-excel]').disabled);};
    });
    await button('print-current').click();await frame.waitForFunction(()=>window.__virtualPrintCount===1);assert.equal(await frame.locator('#print-root svg').count(),1);await writeFile(artifactDirectory+'/current-print.svg',await frame.locator('#print-root').innerHTML());
    await button('print-form').click();await frame.waitForFunction(()=>window.__virtualPrintCount===2);assert.equal(await frame.locator('#print-root svg').count(),1);
    assert.deepEqual(await frame.evaluate(()=>window.__virtualExcelLocked),[true,true]);
  });
  await step('교과군 생성·학교 설정·성능 측정',async()=>{
    await button('new-dept').click();await frame.locator('#dialog [name=name]').fill('가상시험교과');await submit('시트 추가');await button('save-sheet').click();await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장됨');
    await frame.locator('[data-view=settings]').click();await checkUi(page,'settings',artifactDirectory,frame);await frame.locator('#school-form [name=name]').fill('가상시험학교');await frame.locator('#school-form button[type=submit]').click();await frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장됨');
    await button('performance').click();assert.match(await frame.locator('#dialog').innerText(),/클라이언트/);await frame.locator('[data-perf=close]').click();
    await page.screenshot({path:artifactDirectory+'/02-settings.png',fullPage:true});
  });
  const tab=id=>frame.locator(`[data-sheet="${id}"]`);
  const order=()=>frame.locator('[data-sheet]').evaluateAll(tabs=>tabs.map(t=>t.dataset.sheet));
  const view=name=>frame.locator('[data-view="'+name+'"]');
  const selected=()=>frame.locator('[data-sheet][aria-selected=true]').getAttribute('data-sheet');
  const pending=()=>frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장 전');
  const saved=()=>frame.waitForFunction(()=>document.querySelector('.header-save')?.textContent==='저장됨');
  const writeFor=(path,response)=>response.url().endsWith('/api/courseWorkspace')&&response.request().postDataJSON()?.method==='PUT'&&response.request().postDataJSON()?.path===path;
  const saveDepartment=async(id,status=200)=>{
    const response=page.waitForResponse(r=>writeFor('/sheets/'+id,r));
    await button('save-sheet').click();
    const result=await response;assert.equal(result.status(),status);
    await frame.waitForFunction(()=>!document.querySelector('[data-action=save-sheet]').disabled);
    if(status===200)await saved();
    return result.json();
  };
  const addCourse=async name=>{
    const picker=frame.locator('[data-control=new-course]');
    await picker.focus();await picker.selectOption({label:name});await button('add-course').click();
  };
  const checkAdminCourseTools=async()=>{
    await button('new-custom').waitFor();assert.equal(await button('add-course').count(),1);
    assert.equal(await view('settings').count(),1);
  };
  const third=(await order()).at(-1);
  await step('과목 개설과 직접 추가를 저장한 뒤 다른 교과군에 관리자 도구가 표시된다',async()=>{
    await tab(third).click();await addCourse('공통국어1');await saveDepartment(third);
    await tab('d1').click();await checkAdminCourseTools();
    await tab(third).click();await button('new-custom').click();
    await frame.locator('#dialog [name=name]').fill('가상직접추가');await submit('과목 추가');
    await saveDepartment(third);await tab('d1').click();await checkAdminCourseTools();
  });
  await step('실제 sheet_locked 403에도 관리자 도구와 로컬 과목 입력이 유지된다',async()=>{
    await tab('d2').click();await frame.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
    await view('validation').click();await button('submit').click();await submit('제출');await assertStatusSaved('d2','submitted');
    const conflict=route=>route.request().postDataJSON()?.path==='/sheets/d2'
      ?route.fulfill({status:409,json:{ok:false,code:'conflict',error:'가상 저장 충돌'}}):route.fallback();
    await page.route(courseApi,conflict);
    try{
      await button('reopen').click();
      await frame.locator('#toast.error').filter({hasText:'가상 저장 충돌'}).waitFor();
      await pending();
      assert.equal(await serverStatus('d2'),'submitted');
      assert(await button('submit').isVisible(),'입력 재개 변경이 저장 전 상태로 남는다');
    }finally{await page.unroute(courseApi,conflict);}
    await view('sheet').click();await addCourse('공통국어1');
    const newCourse=frame.locator('.plan-row').last(),courseId=await newCourse.getAttribute('data-course');
    await newCourse.locator('[data-action=configure-group]').first().click();await submit('적용');
    await button('new-teacher-subject').click();await frame.locator('[data-edit=teacher-course]').last().selectOption(courseId);
    const allocation=frame.locator('[data-edit=allocation]').last();
    await allocation.fill('3');await allocation.press('Tab');
    const rejected=page.waitForResponse(r=>writeFor('/sheets/d2',r));
    await view('validation').click();await button('submit').click();await submit('제출');
    const response=await rejected;assert.equal(response.status(),403);assert.equal((await response.json()).code,'sheet_locked');
    await pending();
    await tab('d1').click();await checkAdminCourseTools();await tab('d2').click();
    assert.equal(await frame.locator('.plan-row[data-course="'+courseId+'"]').count(),1);
    await dataAction('refresh');await submit('확인');await saved();
  });
  await step('제출된 교과군은 이름 변경·순서 이동·삭제가 잠긴다',async()=>{
    const before=await order();
    await tab('d2').dblclick();await tab('d2').press('F2');await tab('d2').press('Alt+ArrowRight');
    assert.equal(await frame.locator('.department-name-input').count(),0);assert.deepEqual(await order(),before);
    assert(await button('delete-dept').isDisabled());assert(await button('rename-dept').isDisabled());
    await view('validation').click();await button('reopen').click();await assertStatusSaved('d2','draft');
    await view('sheet').click();
  });
  const drag=async(from,to,cancel)=>{
    const start=await tab(from).boundingBox(),end=await tab(to).boundingBox();
    await page.mouse.move(start.x+start.width/2,start.y+start.height/2);await page.mouse.down();
    await page.mouse.move(end.x+end.width/2,end.y+end.height/2,{steps:8});
    await tab(to).and(frame.locator('[data-department-drop]')).waitFor();
    if(cancel==='Escape')await page.keyboard.press('Escape');
    if(cancel==='pointercancel')await tab(from).dispatchEvent('pointercancel',{pointerId:1});
    await page.mouse.up();
  };
  await step('교과군 포인터 순서 이동·취소와 Alt 이동이 저장 후 유지된다',async()=>{
    assert.deepEqual(await order(),['d1','d2',third]);
    await tab('d1').click();await tab('d1').and(frame.locator('[aria-selected=true]')).waitFor();
    assert.deepEqual(await order(),['d1','d2',third]);
    await drag('d1','d2','Escape');assert.deepEqual(await order(),['d1','d2',third]);assert.equal(await selected(),'d1');
    await drag('d2','d1','pointercancel');assert.deepEqual(await order(),['d1','d2',third]);
    await drag('d1','d2');assert.deepEqual(await order(),['d2','d1',third]);assert.equal(await selected(),'d1');
    await tab(third).press('Alt+ArrowLeft');assert.deepEqual(await order(),['d2',third,'d1']);
    await tab(third).press('Alt+ArrowRight');assert.deepEqual(await order(),['d2','d1',third]);
    await tab(third).and(frame.locator(':focus')).waitFor({timeout:3000});await pending();
    const response=page.waitForResponse(r=>writeFor('/global',r));await button('save-sheet').click();
    assert.equal((await response).status(),200);await saved();
    await dataAction('refresh');await saved();assert.deepEqual(await order(),['d2','d1',third]);
    await resizeViewport(page,{width:390,height:844});
    const start=await tab('d2').boundingBox(),end=await tab('d1').boundingBox();
    const cdp=await context.newCDPSession(page);
    const point=box=>({x:box.x+box.width/2,y:box.y+box.height/2});
    try{
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(start)]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(end)]});
      await tab('d1').and(frame.locator('[data-department-drop=after]')).waitFor();
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await frame.locator('[data-sheet]').first().and(tab('d1')).waitFor();
      assert.deepEqual(await order(),['d1','d2',third]);
    }finally{await cdp.detach();await resizeViewport(page,{width:1440,height:1000});}
    await tab('d2').press('Alt+ArrowLeft');await saved();assert.deepEqual(await order(),['d2','d1',third]);
  });
  await step('교과군 이름을 더블클릭·F2·초점 이동으로 편집하고 잘못된 이름은 거부한다',async()=>{
    const name=frame.locator('.department-name-input'),title=frame.locator('.sheet-title-line h1');
    await tab('d2').dblclick();await name.waitFor();await name.fill('가상취소명');
    assert(await frame.evaluate(()=>window.hasUnsavedCourseChanges()));await name.press('Escape');
    assert.equal(await frame.evaluate(()=>window.hasUnsavedCourseChanges()),false);
    assert.equal(await tab('d2').innerText(),'가상수학');
    await tab('d2').and(frame.locator(':focus')).waitFor({timeout:3000});
    await tab('d2').dblclick();await name.fill('가상인라인수학');await name.press('Enter');
    assert.equal(await title.innerText(),'가상인라인수학');
    await tab('d2').press('F2');await name.fill('가상국어');await name.press('Enter');
    assert.match(await frame.locator('#toast').innerText(),/같은 이름/);
    await tab('d2').press('F2');await name.fill('  ');await name.press('Enter');
    assert.match(await frame.locator('#toast').innerText(),/교과군명을 입력/);
    await tab('d2').press('F2');await name.fill('가상변경수학');await name.press('Enter');
    assert.equal(await title.innerText(),'가상변경수학');await pending();await saveDepartment('d2');
    await tab('d2').press('F2');await name.fill('가상최종수학');
    await button('save-sheet').click();await saved();
    await dataAction('refresh');await saved();assert.equal(await tab('d2').innerText(),'가상최종수학');
    await checkUi(page,'department-tabs',artifactDirectory,frame);
  });
  await step('미저장 학교명은 상단 메뉴와 하단 탭 이동을 막고 교과군 삭제를 열 수 없다',async()=>{
    await view('settings').click();
    const school=frame.locator('#school-form [name=name]'),originalSchool=await school.inputValue();
    await school.fill('가상미저장학교');const originalOrder=await order();
    await view('sheet').click();await view('validation').click();
    await excel().click();
    assert.equal(await view('settings').getAttribute('aria-current'),'page');
    assert.match(await frame.locator('#toast').innerText(),/학교 설정을 먼저 저장/);
    assert.equal(await school.inputValue(),'가상미저장학교');
    assert.equal(await button('delete-dept').count(),0);assert.equal(await frame.locator('#dialog[open]').count(),0);
    await tab(third).press('Alt+ArrowLeft');await tab(third).click();
    assert.equal(await school.inputValue(),'가상미저장학교');assert.deepEqual(await order(),originalOrder);
    await school.fill(originalSchool);
  });
  await step('교과군 삭제 요약·취소·저장 및 다른 교과군 미저장 입력을 보존한다',async()=>{
    await tab('d1').click();await tab('d1').and(frame.locator('[aria-selected=true]')).waitFor();
    const name=frame.locator('[data-edit=teacher-name]').first();
    await name.fill('가상다른교과미저장');await name.press('Tab');await pending();
    await tab(third).click();await tab(third).and(frame.locator('[aria-selected=true]')).waitFor();
    await tab(third).press('Alt+ArrowLeft');await button('delete-dept').click();
    assert.match(await frame.locator('#toast').innerText(),/학교 설정을 먼저 저장/);
    await tab(third).press('Alt+ArrowRight');
    await name.fill('가상삭제대상미저장');await name.press('Tab');
    await button('delete-dept').click();
    const summary=frame.locator('#dialog');
    assert.match(await summary.innerText(),/가상시험교과/);
    assert.match(await summary.innerText(),/과목 2개 · 교사 1명 · 배정 시수 0시간/);
    assert.match(await summary.innerText(),/저장 전 입력도 함께 삭제/);
    await checkUi(page,'department-delete',artifactDirectory,frame);
    await summary.getByRole('button',{name:'취소',exact:true}).click();
    assert.equal(await name.inputValue(),'가상삭제대상미저장');assert.ok((await order()).includes(third));
    let requests=0;const started=Promise.withResolvers(),release=Promise.withResolvers();
    const gate=async route=>{
      if(route.request().postDataJSON()?.path!=='/global')return route.fallback();
      requests++;started.resolve();await release.promise;return route.continue();
    };
    await page.route('**/api/courseWorkspace',gate);
    try{
      await button('delete-dept').click();const response=page.waitForResponse(r=>writeFor('/global',r));
      await submit('삭제');await started.promise;
      assert(await button('delete-dept').isDisabled());
      assert(await summary.getByRole('button',{name:'취소',exact:true}).isDisabled());
      await page.keyboard.press('Escape');assert(await summary.isVisible());
      release.resolve();assert.equal((await response).status(),200);
      await tab(third).waitFor({state:'detached'});assert.equal(requests,1);
    }finally{release.resolve();await page.unroute('**/api/courseWorkspace',gate);}
    assert.equal(await selected(),'d1');assert.equal(await name.inputValue(),'가상다른교과미저장');
    assert.equal((await h.api('/workspace?departmentId='+third,'GET',undefined,await h.login(true))).status,404);
    await saveDepartment('d1');await dataAction('refresh');await saved();assert.deepEqual(await order(),['d2','d1']);
  });
  await step('다른 관리자가 수정한 교과군 삭제는 409로 거부되고 마지막 교과군은 잠긴다',async()=>{
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const gate=async route=>{
      const {path,method,data}=route.request().postDataJSON();
      if(path!=='/workspace'||method!=='GET'||data.departmentId!=='d2')return route.fallback();
      started.resolve();await release.promise;return route.continue();
    };
    await page.route('**/api/courseWorkspace',gate);
    try{
      await tab('d2').click();await started.promise;assert(await button('delete-dept').isDisabled());
      release.resolve();await frame.locator('[data-edit=teacher-name][data-id=teacher-d2]').waitFor();
    }
    finally{release.resolve();await page.unroute('**/api/courseWorkspace',gate);}
    const admin=await h.login(true),current=(await h.api('/workspace?departmentId=d2','GET',undefined,admin)).data;
    const part=current.parts[0];part.teachers[0].name='가상다른관리자수정';
    assert.equal((await h.api('/sheets/d2','PUT',{part,revision:current.revisions.d2,globalRevision:current.globalRevision,operationId:'browser-concurrent-deletion'},admin)).status,200);
    await button('delete-dept').click();
    assert.match(await frame.locator('#dialog').innerText(),/과목 1개 · 교사 1명 · 배정 시수 3시간/);
    const response=page.waitForResponse(r=>writeFor('/global',r));await submit('삭제');
    assert.equal((await response).status(),409);
    await frame.getByText('다른 사용자가 이 교과군을 저장했습니다. 최신 내용을 확인하세요.',{exact:true}).waitFor();
    assert.deepEqual(await order(),['d2','d1']);assert.equal(await selected(),'d2');
    const name=frame.locator('[data-edit=teacher-name]').first();
    assert.notEqual(await name.inputValue(),'가상다른관리자수정');
    await frame.locator('#dialog').getByRole('button',{name:'취소',exact:true}).click();
    await dataAction('refresh');await saved();assert.equal(await name.inputValue(),'가상다른관리자수정');
    await button('delete-dept').click();const deleted=page.waitForResponse(r=>writeFor('/global',r));
    await frame.locator('#dialog button[type=submit]').press('Enter');
    assert.equal((await deleted).status(),200);await tab('d2').waitFor({state:'detached'});
    await frame.locator('[data-edit=teacher-name][data-id=teacher-d1]').waitFor();
    assert(await button('delete-dept').isDisabled());
  });
  await step('다른 메뉴의 401이 먼저 와도 시수배당 초안과 복원 알림을 되살리고 다시 저장한다',async()=>{
    const pane=page.locator('#course-pane iframe');
    await pane.evaluate(el=>{window.courseFrameBeforeAuth=el;});
    const sameFrame=()=>page.evaluate(()=>document.querySelector('#course-pane iframe')===window.courseFrameBeforeAuth);
    const name=frame.locator('[data-edit=teacher-name][data-id=teacher-d1]'),draft='가상공통401보존';
    await name.fill(draft);await name.press('Tab');await pending();
    await h.sql("DELETE FROM sessions WHERE role='admin'");
    const writeSeen=Promise.withResolvers(),releaseWrite=Promise.withResolvers();
    const gate=async route=>{
      if(!sheetSave(route.request()))return route.fallback();
      try{
        const response=await route.fetch();
        writeSeen.resolve(response.status());await releaseWrite.promise;
        await route.fulfill({response});
      }catch(error){writeSeen.reject(error);throw error;}
    };
    await page.route('**/api/courseWorkspace',gate);
    try{
      await button('save-sheet').click();assert.equal(await writeSeen.promise,401);
      const settings401=page.waitForResponse(r=>r.url().endsWith('/api/adminSettings')&&r.status()===401);
      await clickMenu(page,page.locator('#sidebar [data-tab=settings]'));
      assert.equal((await (await settings401).json()).code,'AUTH_REQUIRED');
      await page.locator('#password').waitFor();
      assert(await sameFrame());assert(await pane.isHidden());
      assert(await page.evaluate(()=>sessionStorage.getItem('timetable.admin')===null));

      await page.locator('#password').fill('1234');await page.getByRole('button',{name:'로그인',exact:true}).click();
      await pane.waitFor();assert(await sameFrame());assert.equal(await name.inputValue(),draft);
      await page.getByText('이전 세션의 미저장 입력을 복원했습니다',{exact:true}).waitFor();
      const delayed401=page.waitForResponse(r=>sheetSave(r.request())&&r.status()===401);
      releaseWrite.resolve();
      assert.equal((await (await delayed401).json()).code,'AUTH_REQUIRED');
      await frame.waitForFunction(()=>!document.querySelector('[data-action=save-sheet]').disabled);
      assert(await page.locator('[data-action=logout]').isVisible());assert(await sameFrame());assert.equal(await name.inputValue(),draft);
    }finally{releaseWrite.resolve();await page.unrouteAll({behavior:'wait'});}
    await save();
    assert.equal((await h.sql("SELECT json_extract(payload,'$.teachers[0].name') AS name FROM ca_sheets WHERE id='d1'")).results[0].name,draft);
  });
  await step('서버가 관리자 아님을 확인한 경우 입력 모드로 전환된다',async()=>{
    const forceInputRole=route=>{
      const args=route.request().postDataJSON();
      return route.continue({postData:{...args,role:'teacher'}});
    };
    await page.route('**/api/courseWorkspace',forceInputRole);
    try{
      await tab('d1').press('F2');const name=frame.locator('.department-name-input');await name.fill('가상권한전환');await name.press('Enter');
      assert.equal((await saveDepartment('d1',403)).code,'admin_required');
      await view('settings').waitFor({state:'detached'});
      assert.equal(await button('new-custom').count(),0);assert.equal(await button('delete-dept').count(),0);
      assert.equal(await tab('d1').innerText(),'가상권한전환');await pending();
    }finally{await page.unroute('**/api/courseWorkspace',forceInputRole);}
  });
  const performanceReport=await frame.evaluate(()=>window.ALLOCATION_PERFORMANCE.snapshot());
  assert.ok(performanceReport.samples.some(s=>s.action==='load'));assert.ok(performanceReport.samples.some(s=>s.action==='save'));assert.deepEqual(errors,[]);
  assert.doesNotMatch(JSON.stringify(performanceReport),/virtual-access-2026|virtual-admin-2026|가상복원교사|Bearer/);
  assert.equal(new URL(page.url()).origin,new URL(url).origin);
  const report={environment:'platform login + local Miniflare D1 + headless Chromium; synthetic data only',steps,errors,performance:performanceReport};
  await writeFile(artifactDirectory+'/browser.json',JSON.stringify(report,null,2)+'\n');
  console.log(`브라우저 시험 ${steps.length}개 통과`);
}finally{await browser?.close();await h.close();}

await import('./focus-browser.mjs');
await import('./fit-browser.mjs');
await import('./rows-notice-browser.mjs');
await import('./hour-limits-browser.mjs');
