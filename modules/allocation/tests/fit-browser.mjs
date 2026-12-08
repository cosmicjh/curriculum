import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {chromiumChannel,resizeViewport} from '../../../tests/browser-viewport.mjs';
import {clickMenu} from '../../../tests/navigation-helper.mjs';
import {createHarness} from './harness.mjs';
import {fitState} from './fixtures/fit.js';
import {assemble} from '../server/validation.js';
import {currentFormModel} from '../shared/print.js';
import {allocationExcel} from '../shared/excel.js';
import '../../../scripts/build.mjs';

const dir='test-results/allocation-rows-notice',gapDir='test-results/teacher-gap',viewport={width:1920,height:1080};
const h=await createHarness(fitState());
let browser;
await mkdir(dir,{recursive:true});
await mkdir(gapDir,{recursive:true});

function geometry(){
  const tables=[...document.querySelectorAll('.allocation-table')];
  const boxes=tables.map(table=>{
    const cols=[...table.querySelectorAll('col')].map(col=>col.getBoundingClientRect());
    return {boundaries:cols.map(col=>col.right),widths:cols.map(col=>col.width),
      available:table.parentElement.clientWidth,scrollWidth:table.parentElement.scrollWidth};
  });
  const rows=[...document.querySelectorAll('.teacher-row')].map(row=>{
    const cells=[...row.cells].map(cell=>{
      const style=getComputedStyle(cell),gap=getComputedStyle(cell,'::before');
      return {line:style.borderTopWidth,color:style.borderTopColor,gap:gap.height,gapColor:gap.backgroundColor,
        edge:gap.borderBottomWidth,edgeColor:gap.borderBottomColor};
    });
    return {teacher:row.dataset.teacher,height:row.getBoundingClientRect().height,cells};
  });
  const identities=[...document.querySelectorAll('.teacher-identity')].map(row=>[...row.children].map(control=>{
    const {left,right,top,bottom}=control.getBoundingClientRect();
    return {left,right,center:(top+bottom)/2};
  }));
  const split=['.split-plan-button','.split-assignment'].map(selector=>{
    const button=document.querySelector(selector),small=button.querySelector('small');
    return {label:small.textContent,title:button.title,ellipsis:getComputedStyle(small).textOverflow,
      clipped:small.scrollWidth>small.clientWidth,font:getComputedStyle(small).fontSize};
  });
  const buttons=[...document.querySelectorAll('button')].filter(button=>button.checkVisibility()&&button.offsetWidth);
  const headings=[...document.querySelectorAll('.class-labels th[data-column]')];
  const input=document.querySelector('[data-edit=allocation]'),style=getComputedStyle(input),measure=document.createElement('canvas').getContext('2d');
  measure.font=style.font;
  const number={textWidth:measure.measureText('12').width,
    available:input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)};
  return {boxes,rows,identities,split,
    clippedHeadings:headings.filter(th=>th.scrollWidth>th.clientWidth)
      .map(th=>({label:th.dataset.column,content:th.scrollWidth,available:th.clientWidth})),number,
    gridFont:getComputedStyle(tables[1]).fontSize,overflow:document.documentElement.scrollWidth>innerWidth,
    minButtonHeight:Math.min(...buttons.map(button=>button.getBoundingClientRect().height))};
}

function assertRows(layout,controls,contentHeight){
  for(const [index,row] of layout.rows.entries()){
    const boundary=index>0&&row.teacher!==layout.rows[index-1].teacher;
    for(const cell of row.cells){
      assert.equal(cell.line,boundary?'1px':'0px');
      if(boundary){
        assert.equal(cell.color,'rgb(255, 255, 255)');
        assert.equal(cell.gap,'6px');
        assert.equal(cell.gapColor,'rgb(255, 255, 255)');
        assert.equal(cell.edge,'1px');
        assert.equal(cell.edgeColor,'rgb(232, 232, 232)');
      }
    }
    assert.equal(row.height-(boundary?7:0),contentHeight,JSON.stringify(row));
  }
  const single=layout.rows.filter(row=>row.teacher==='d1-t4');
  const double=layout.rows.filter(row=>row.teacher==='d1-t1');
  assert.equal(single.length,1);
  assert.equal(double.length,2);
  assert(Math.abs(single[0].height-double[0].height)<=1,JSON.stringify([single[0].height,double[0].height]));
  for(const line of layout.identities){
    assert.equal(line.length,controls);
    assert(line.every((control,index)=>Math.abs(control.center-line[0].center)<1&&(!index||control.left>=line[index-1].right)));
  }
}

async function verifyTeacherGap(page,frame,role,png){
  const geometry=await frame.locator('.teacher-start[data-teacher=d1-t1]').evaluate(row=>{
    const cells=[...row.cells];
    const {left,top,right}=row.getBoundingClientRect();
    return {
      left:Math.ceil(left),right:Math.floor(right),top:Math.round(top),
      join:Math.round(row.nextElementSibling.getBoundingClientRect().top),
      cropRight:Math.floor(cells[17].getBoundingClientRect().right),
      columns:cells.map(cell=>{
        const {left,width}=cell.getBoundingClientRect();
        return {x:Math.floor(left+width/2),spansJoin:cell.rowSpan>1,kind:cell.className};
      })
    };
  });
  const {left,right,top,join,cropRight,columns}=geometry;
  await page.screenshot({path:gapDir+'/'+(chromiumChannel??'chromium')+'-'+role+'.png',animations:'disabled',
    clip:{x:left,y:top-34,width:cropRight-left,height:join-top+68}});
  const {gapInk,brokenEdge,samples}=await frame.evaluate(async ({base64,left,right,top,join,columns})=>{
    const png=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    const image=await createImageBitmap(new Blob([png],{type:'image/png'}));
    const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d');
    ctx.drawImage(image,0,0);
    const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3);
    const gapInk=ctx.getImageData(left,top,right-left,6).data.findIndex((value,index)=>index%4!==3&&value!==255);
    const brokenEdge=ctx.getImageData(left,top+6,right-left,1).data.findIndex((value,index)=>index%4!==3&&value!==232);
    const samples=columns.map(({x})=>({
      boundary:Array.from({length:8},(_,index)=>pixel(x,top-1+index)),
      content:pixel(x,top+7),
      join:[pixel(x,join-2),pixel(x,join-1),pixel(x,join)]
    }));
    return {gapInk,brokenEdge,samples};
  },{base64:png.toString('base64'),left,right,top,join,columns});
  const line=[232,232,232],white=[255,255,255],gray=[214,214,214];
  assert.equal(columns.length,51);
  assert.equal(gapInk,-1,'No vertical grid lines through the six white pixels');
  assert.equal(brokenEdge,-1,'The light gray edge runs across the full table');
  const expected=[line,...Array(6).fill(white),line];
  for(const [index,{boundary,content,join:[above,edge,below]}] of samples.entries()){
    const {kind,spansJoin}=columns[index],label=`${role} column ${index+1} (${kind})`;
    assert.deepEqual(boundary,expected,label);
    if(spansJoin)assert.deepEqual([above,edge,below],Array(3).fill(content),label);
    else{
      assert.deepEqual(edge,line,label);
      assert.deepEqual(above,content,label);
      assert.notDeepEqual(below,line,label);
    }
  }
  for(const [kind,color] of [['assignment-cell allocation-ready',white],['inactive-cell',gray]]){
    const index=columns.findIndex(column=>column.kind===kind);
    assert(index>=0,`${role} missing ${kind}`);
    assert.deepEqual(samples[index].content,color,`${role} ${kind}`);
    if(kind==='inactive-cell')assert.deepEqual(samples[index].join,[gray,line,gray],`${role} adjacent gray cells`);
  }
}

async function verifyBoundarySelection(frame,role){
  const row=frame.locator('.teacher-start[data-teacher=d1-t1]');
  const input=row.locator('[data-edit=allocation]').first();
  await input.click();
  const active=row.locator('td.active-cell');
  await active.waitFor();
  assert(await active.locator('[data-edit=allocation]').evaluate(node=>node===document.activeElement));
  const png=await active.screenshot({path:dir+'/'+role+'-boundary-selection.png',animations:'disabled'});
  const pixels=await frame.evaluate(async base64=>{
    const png=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    const image=await createImageBitmap(new Blob([png],{type:'image/png'}));
    const canvas=new OffscreenCanvas(image.width,image.height),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3);
    const x=Math.floor(image.width/2),y=Math.floor(image.height/2);
    return [...Array.from({length:7},(_,y)=>pixel(x,y)),pixel(x,8),pixel(x,image.height-3),pixel(1,y),pixel(image.width-3,y)];
  },png.toString('base64'));
  assert.deepEqual(pixels,[...Array(6).fill([255,255,255]),[232,232,232],...Array(4).fill([89,89,89])]);
  const select=row.locator('[data-edit=teacher-course]');
  await select.focus();
  const focus=await select.evaluate(node=>{
    const cell=node.closest('td'),ring=getComputedStyle(cell,'::before');
    return {active:cell.classList.contains('active-cell'),offset:ring.top,shadow:ring.boxShadow};
  });
  assert.equal(focus.active,false);
  assert.equal(focus.offset,'6px');
  assert.match(focus.shadow,/rgb\(170, 170, 170\) 0px 0px 0px 1px inset/);
}

async function verifySubjectOrder(page,frame){
  const sheet=(await h.api('/workspace','GET',{},await h.login(true))).data.parts[0];
  const rows=frame.locator('.teacher-row[data-teacher=d1-t1]');
  const handles=rows.locator('[data-row-drag=subject]');
  const firstId=await handles.first().getAttribute('data-id');
  const handle=rows.locator(`[data-id="${firstId}"][data-row-drag=subject]`);
  assert.equal(await handles.count(),2);
  assert.match(await handle.getAttribute('aria-label'),/^가상교사 1-1 가상과목 [12] 순서 이동$/);
  assert.equal(await frame.locator('.teacher-row[data-teacher=d1-t0] [data-row-drag=subject]').count(),0);
  const rowsWithBlank=frame.locator('.teacher-row[data-teacher=d1-t2]');
  assert.equal(await rowsWithBlank.locator('[data-row-drag=subject]').count(),2);
  const blank=rowsWithBlank.locator('[data-id=d1-t2-r1][data-row-drag=subject]');
  assert.match(await blank.getAttribute('aria-label'),/ 빈 과목 행 순서 이동$/);
  const order=()=>rows.evaluateAll(nodes=>nodes.map(row=>row.dataset.course));
  const orderWithBlank=()=>rowsWithBlank.evaluateAll(nodes=>nodes.map(row=>row.dataset.course));
  const original=await order(),reversed=original.toReversed();

  const dragTo=async(target,showDrop,cancel=false)=>{
    const source=await handle.boundingBox(),destination=await target.boundingBox();
    const line=frame.locator('#row-drop-line');
    await page.mouse.move(source.x+source.width/2,source.y+source.height/2);
    await page.mouse.down();
    await page.mouse.move(source.x+source.width/2,destination.y+destination.height*.75,{steps:8});
    await line.waitFor({state:showDrop?'visible':'hidden'});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  await dragTo(frame.locator('.teacher-row[data-teacher=d1-t2] .teacher-subject-cell').first(),false);
  assert.deepEqual(await order(),original);
  await dragTo(rows.last().locator('.teacher-subject-cell'),true,true);
  assert.deepEqual(await order(),original);
  await dragTo(rows.last().locator('.teacher-subject-cell'),true);
  assert.deepEqual(await order(),reversed);

  await handle.press('Space');
  await handle.press('Home');
  await handle.press('Escape');
  assert.deepEqual(await order(),reversed);
  await handle.press('Space');
  await handle.press('ArrowUp');
  await handle.press('Enter');
  assert.deepEqual(await order(),original);
  await handle.press('Space');
  await handle.press('End');
  await handle.press('Enter');
  assert.deepEqual(await order(),reversed);
  assert(await handle.evaluate(node=>node===document.activeElement));
  assert.match(await frame.locator('#row-order-status').textContent(),/2번째/);
  assert.equal(await frame.locator('.header-save').textContent(),'저장 전');
  const blankOriginal=await orderWithBlank(),blankReordered=blankOriginal.toReversed();
  await blank.press('Space');
  await blank.press(blankOriginal[0]===''?'End':'Home');
  await blank.press('Enter');
  assert.deepEqual(await orderWithBlank(),blankReordered);

  const hold=Promise.withResolvers(),pending=Promise.withResolvers(),path='**/api/courseWorkspace';
  const gate=async route=>{
    if(route.request().postDataJSON()?.method==='PUT'){
      pending.resolve();
      await hold.promise;
    }
    await route.fallback();
  };
  await page.route(path,gate);
  try{
    const saved=page.waitForResponse(r=>r.url().endsWith('/api/courseWorkspace')&&r.request().postDataJSON()?.path==='/sheets/d1'&&r.request().postDataJSON()?.method==='PUT');
    await frame.locator('[data-action=save-sheet]').click();
    await pending.promise;
    assert(await handle.isDisabled());
    hold.resolve();
    assert.equal((await saved).status(),200);
    await frame.getByText('저장됨',{exact:true}).waitFor();
  }finally{hold.resolve();await page.unroute(path,gate);}

  const {data}=await h.api('/workspace','GET',{},await h.login(true));
  assert.deepEqual(data.parts[0].assignments,sheet.assignments);
  assert.deepEqual(data.parts[0].teachers.find(t=>t.id==='d1-t1').rows,sheet.teachers.find(t=>t.id==='d1-t1').rows.toReversed());
  assert.deepEqual(data.parts[0].teachers.find(t=>t.id==='d1-t2').rows,sheet.teachers.find(t=>t.id==='d1-t2').rows.toReversed());
  const state=assemble(data.global,data.parts),printed=currentFormModel(state,'d1').teachers.find(t=>t.id==='d1-t1').rows;
  assert.deepEqual(printed.map(row=>row.courseId),reversed);
  const excel=new TextDecoder().decode(allocationExcel(state,state.departments,()=>false));
  const teacherRows=excel.slice(excel.indexOf('가상교사 1-1'),excel.indexOf('가상교사 1-2'));
  assert(teacherRows.includes(printed[0].name)&&teacherRows.indexOf(printed[0].name)<teacherRows.indexOf(printed[1].name));
  const navigated=page.waitForEvent('framenavigated',current=>current===frame);
  await frame.evaluate(()=>{setTimeout(()=>location.reload(),0);});
  await navigated;
  await rows.first().waitFor();
  assert.deepEqual(await order(),reversed);
  assert.deepEqual(await orderWithBlank(),blankReordered);
}

try{
  const origin=await h.listen();
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  const errors=[];
  for(const role of ['teacher','admin']){
    const admin=role==='admin',context=await browser.newContext({viewport,screen:viewport});
    try{
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const page=await context.newPage();
      page.on('pageerror',error=>errors.push(error.message));
      await page.goto(origin+'/'+role+'.html');
      await page.locator('#login-role').selectOption(role);
      await page.locator('#password').fill('1234');
      await page.getByRole('button',{name:'로그인',exact:true}).click();
      await clickMenu(page,page.locator('#sidebar [data-tab=hours]'));
      const pane=page.locator('#course-pane iframe:visible');
      await pane.waitFor();
      const frame=await (await pane.elementHandle()).contentFrame();
      await frame.locator('.teacher-row').first().waitFor();
      await page.waitForFunction(()=>document.fullscreenElement&&document.body.classList.contains('course-focus'));
      assert.deepEqual(await pane.boundingBox(),{x:0,y:0,...viewport});

      const layout=await frame.evaluate(geometry),[plan,teachers]=layout.boxes;
      for(const table of layout.boxes){
        assert.equal(table.widths.length,51);
        assert(table.scrollWidth<=table.available,JSON.stringify(table));
        assert(table.widths.slice(2,-1).every(width=>width>=26&&width<=36));
        assert(table.widths[0]+table.widths[1]<=(admin?316:226));
        assert.equal(table.widths.at(-1),44);
      }
      assert.deepEqual(plan.boundaries,teachers.boundaries);
      assert.equal(layout.gridFont,'12px');
      for(const split of layout.split){
        assert.equal(split.ellipsis,'ellipsis');
        assert.equal(split.font,'10px');
        assert(split.clipped);
        assert(split.title.includes('2C1')&&split.title.includes('2C2'));
      }
      assert(!layout.overflow);
      assert.deepEqual(layout.clippedHeadings,[]);
      assert(layout.number.textWidth<=layout.number.available,JSON.stringify(layout.number));
      assert(layout.minButtonHeight>=32);
      assertRows(layout,admin?4:2,34);
      await frame.evaluate(()=>document.fonts.ready);
      const png=await page.screenshot({path:dir+'/'+role+'-1920x1080.png',animations:'disabled'});
      await verifyTeacherGap(page,frame,role,png);
      await verifyBoundarySelection(frame,role);
      await verifySubjectOrder(page,frame);

      const choice=frame.locator('[data-edit=teacher-course][data-row=d1-t2-r1]');
      await frame.evaluate(()=>{
        window.fitPlan=document.querySelector('.plan-table');
        window.fitNeighbor=document.querySelector('.teacher-row[data-teacher=d1-t0]');
      });
      await choice.focus();
      await choice.selectOption('d1-c3');
      assert.equal(await choice.inputValue(),'d1-c3');
      assert(await choice.evaluate(select=>document.activeElement===select));
      await frame.getByRole('button',{name:'가상교사 1-2 과목 추가',exact:true}).click();
      assert.equal(await frame.locator('.teacher-row[data-teacher=d1-t2][data-course=""]').count(),1);
      assert(await frame.evaluate(()=>window.fitPlan.isConnected&&window.fitNeighbor.isConnected));

      await frame.getByRole('button',{name:'나가기',exact:true}).click();
      await page.waitForFunction(()=>!document.fullscreenElement&&!document.body.classList.contains('course-focus'));
      const width=()=>frame.locator('.teacher-table col.class-width').first().evaluate(col=>col.getBoundingClientRect().width);
      const fullWidth=teachers.widths[2];
      await frame.waitForFunction(fullWidth=>document.querySelector('.teacher-table col.class-width').getBoundingClientRect().width<fullWidth,fullWidth);
      await resizeViewport(page,{width:1200,height:900});
      assert.equal(await width(),26);
      let resized=await frame.evaluate(geometry);
      assert.deepEqual(resized.boxes[0].boundaries,resized.boxes[1].boundaries);
      assert(resized.boxes[1].scrollWidth>resized.boxes[1].available);
      await frame.locator('.sheet-scroll').evaluate(teacher=>{teacher.scrollLeft=teacher.scrollWidth;});
      await frame.waitForFunction(()=>{
        const teacher=document.querySelector('.sheet-scroll'),plan=document.querySelector('.plan-scroll');
        return teacher.scrollLeft>0&&teacher.scrollLeft===plan.scrollLeft;
      });
      await frame.locator('.sheet-scroll').evaluate(teacher=>{teacher.scrollLeft=0;});
      await resizeViewport(page,{width:390,height:844});
      resized=await frame.evaluate(geometry);
      assert(!resized.overflow);
      assert.deepEqual(resized.clippedHeadings,[]);
      assert(resized.number.textWidth<=resized.number.available,JSON.stringify(resized.number));
      assert(resized.minButtonHeight>=44);
      assertRows(resized,admin?4:2,46);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const frozen=teachers.widths[0]+teachers.widths[1];
      console.log(`PASS ${role} 48열 FHD·390px, 학급 ${fullWidth.toFixed(2)}px, 왼쪽 ${frozen}px, 교사 행 ${layout.rows.slice(0,3).map(row=>row.height).join('/')}px, 전체화면 해제·창 크기 변경`);

      if(admin){
        await resizeViewport(page,viewport);
        await frame.getByRole('button',{name:'전체화면',exact:true}).click();
        await page.waitForFunction(()=>document.fullscreenElement&&document.body.classList.contains('course-focus'));
        const name=frame.locator('[data-edit=teacher-name][data-id=d1-t0]');
        await name.fill('가상교사 변경');
        await name.press('Enter');
        const lead=frame.getByRole('checkbox',{name:'가상교사 변경 부장',exact:true});
        assert(await lead.isVisible());
        await lead.check();
        assert(await lead.isChecked());
        assert(await frame.getByRole('button',{name:'가상교사 변경 삭제',exact:true}).isVisible());
        await frame.getByRole('button',{name:'교사 추가',exact:true}).click();
        const blank=frame.locator('[data-edit=teacher-name]').last();
        await blank.fill('가상삭제 대상');
        await blank.press('Enter');
        await frame.getByRole('button',{name:'가상삭제 대상 삭제',exact:true}).click();
        await frame.getByRole('dialog',{name:'교사 행 삭제'}).getByRole('button',{name:'삭제',exact:true}).click();
        assert.equal(await frame.getByRole('button',{name:'가상삭제 대상 삭제',exact:true}).count(),0);
        await frame.locator('[data-action=save-sheet]').click();
        await frame.getByText('저장됨',{exact:true}).waitFor();
        const {data}=await h.api('/workspace','GET',undefined,await h.login(true));
        const saved=data.parts[0].teachers;
        assert(saved.find(teacher=>teacher.name==='가상교사 변경').isLead);
        assert(!saved.some(teacher=>teacher.name==='가상삭제 대상'));
        await frame.getByRole('button',{name:'학교 설정',exact:true}).click();
        await frame.getByRole('spinbutton',{name:'1학년 원반 수',exact:true}).fill('12');
        await frame.getByRole('button',{name:'학교 설정 저장',exact:true}).click();
        await frame.getByText('저장됨',{exact:true}).waitFor();
        await frame.getByRole('button',{name:'배당표',exact:true}).click();
        assert.equal(await frame.locator('.plan-table .class-labels th[data-column]').count(),49);
        assert(await width()<fullWidth);
        console.log('PASS 관리자 부장·교사 삭제, 접근성 이름 갱신, 학교 설정 학급 수 변경');
      }
    }finally{await context.close();}
  }
  assert.deepEqual(errors,[]);
}finally{await browser?.close();await h.close();}
