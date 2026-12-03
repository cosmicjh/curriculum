import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
import {chromiumChannel,resizeViewport} from '../../../tests/browser-viewport.mjs';
import {clickMenu} from '../../../tests/navigation-helper.mjs';
import {createHarness} from './harness.mjs';
import {fitState} from './fixtures/fit.js';
import '../../../scripts/build.mjs';

const dir='test-results/allocation-fit',viewport={width:1920,height:1080};
const h=await createHarness(fitState());
let browser;
await mkdir(dir,{recursive:true});

function geometry(){
  const tables=[...document.querySelectorAll('.allocation-table')];
  const boxes=tables.map(table=>{
    const cols=[...table.querySelectorAll('col')].map(col=>col.getBoundingClientRect());
    return {boundaries:cols.map(col=>col.right),widths:cols.map(col=>col.width),
      available:table.parentElement.clientWidth,scrollWidth:table.parentElement.scrollWidth};
  });
  const heights=id=>[...document.querySelectorAll('.teacher-row[data-teacher="'+id+'"]')].map(row=>row.getBoundingClientRect().height);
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
  return {boxes,single:heights('d1-t0'),double:heights('d1-t1'),identities,split,
    clippedHeadings:headings.filter(th=>th.scrollWidth>th.clientWidth)
      .map(th=>({label:th.dataset.column,content:th.scrollWidth,available:th.clientWidth})),number,
    gridFont:getComputedStyle(tables[1]).fontSize,overflow:document.documentElement.scrollWidth>innerWidth,
    minButtonHeight:Math.min(...buttons.map(button=>button.getBoundingClientRect().height))};
}

function assertRows(layout,controls){
  assert.equal(layout.single.length,1);
  assert.equal(layout.double.length,2);
  assert(layout.double.every(height=>Math.abs(height-layout.single[0])<=1),JSON.stringify([layout.single,layout.double]));
  for(const line of layout.identities){
    assert.equal(line.length,controls);
    assert(line.every((control,index)=>Math.abs(control.center-line[0].center)<1&&(!index||control.left>=line[index-1].right)));
  }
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
      assertRows(layout,admin?4:2);
      await frame.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:dir+'/'+role+'-1920x1080.png',animations:'disabled'});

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
      assertRows(resized,admin?4:2);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const frozen=teachers.widths[0]+teachers.widths[1];
      console.log(`PASS ${role} 48열 FHD·390px, 학급 ${fullWidth.toFixed(2)}px, 왼쪽 ${frozen}px, 교사 행 ${[...layout.single,...layout.double].join('/')}px, 전체화면 해제·창 크기 변경`);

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
