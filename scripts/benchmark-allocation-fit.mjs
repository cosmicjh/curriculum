import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {chromiumChannel,disableFullscreen} from '../tests/browser-viewport.mjs';
import {createHarness} from '../modules/allocation/tests/harness.mjs';
import {fitState} from '../modules/allocation/tests/fixtures/fit.js';
import {demoSeed} from '../modules/allocation/tests/fixtures/demo.js';
const [label='sample',iterationCount='20']=process.argv.slice(2),iterations=Number(iterationCount);
assert(/^[a-z0-9-]+$/.test(label)&&Number.isInteger(iterations)&&iterations>0);
if(!process.argv.includes('--reuse-build'))await import('./build.mjs');
const dir='test-results/allocation-fit',state=fitState(),h=await createHarness(state);
const seed=demoSeed(state).trim().split(/;\s*/).filter(Boolean);
const samples=[],profiles={};
let browser;
await mkdir(dir,{recursive:true});

try{
  const origin=await h.listen();
  browser=await chromium.launch({headless:true,channel:chromiumChannel});
  const signIn=await browser.newContext();
  await disableFullscreen(signIn);
  await signIn.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const login=await signIn.newPage();
  await login.goto(origin+'/admin.html');
  await login.locator('#login-role').selectOption('admin');
  await login.locator('#password').fill('1234');
  await login.getByRole('button',{name:'로그인',exact:true}).click();
  await login.locator('#sidebar [data-tab=hours]').waitFor();
  const storageState=await signIn.storageState();
  const adminSession=await login.evaluate(()=>sessionStorage.getItem('timetable.admin'));
  assert(adminSession);
  await signIn.close();
  for(let index=0;index<=iterations;index++){
    if(index)for(const sql of seed)await h.sql(sql.replace(/\b(FROM|INTO|UPDATE) (workspace|sheets)\b/g,'$1 ca_$2'));
    const context=await browser.newContext({storageState,viewport:{width:1920,height:1080},screen:{width:1920,height:1080}});
    try{
      await disableFullscreen(context);
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await context.addInitScript(({origin,adminSession})=>{
        if(window===window.top&&location.origin===origin)sessionStorage.setItem('timetable.admin',adminSession);
      },{origin,adminSession});
      await context.addInitScript(()=>{
        window.fitBench={longTasks:[]};
        new PerformanceObserver(list=>window.fitBench.longTasks.push(...list.getEntries().map(({startTime,duration})=>({startTime,duration}))))
          .observe({type:'longtask',buffered:true});
        document.addEventListener('click',event=>{
          if(event.target.closest('#sidebar [data-tab="hours"]'))window.fitBench.menu=performance.timeOrigin+performance.now();
        },true);
      });
      const page=await context.newPage(),cdp=await context.newCDPSession(page),api=[],timings={};
      await cdp.send('Performance.enable');
      if(index===0)await cdp.send('Profiler.enable');
      const counters=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics
        .filter(({name})=>['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration'].includes(name))
        .map(({name,value})=>[name,value]));
      page.on('response',async response=>{
        if(!response.url().endsWith('/api/courseWorkspace'))return;
        const {path,method}=response.request().postDataJSON(),headers=await response.allHeaders();
        api.push({path,method,status:response.status(),serverTiming:headers['server-timing']??null,
          rowsRead:Number(headers['x-d1-rows-read']),rowsWritten:Number(headers['x-d1-rows-written'])});
      });
      await page.goto(origin+'/admin.html');
      const menu=page.locator('#sidebar [data-tab=hours]');
      await menu.waitFor();
      async function measure(name,action){
        const before=await counters();
        if(index===0)await cdp.send('Profiler.start');
        const timing=await action();
        if(index===0)profiles[name]=(await cdp.send('Profiler.stop')).profile;
        const after=await counters();
        timings[name]={...timing,...Object.fromEntries(Object.keys(after).map(key=>[key,after[key]-before[key]]))};
      }
      const pane=page.locator('#course-pane iframe:not([hidden])');
      let frame;
      await measure('firstDisplay',async()=>{
        await menu.click();
        frame=await (await pane.elementHandle()).contentFrame();
        await frame.locator('.teacher-row').first().waitFor().catch(async error=>{
          throw new Error(await frame.locator('body').innerText(),{cause:error});
        });
        const start=await page.evaluate(()=>window.fitBench.menu);
        const firstTable=await frame.evaluate(()=>performance.timeOrigin+performance.now());
        assert(Number.isFinite(start)&&firstTable>=start);
        return {workMs:firstTable-start};
      });
      assert.equal(await frame.locator('.plan-table .class-labels th[data-column]').count(),48);
      if(index===0)await page.screenshot({path:dir+'/'+label+'-benchmark.png'});

      const run=(kind,selector,value,ready)=>frame.evaluate(async({kind,selector,value,ready})=>{
        const node=document.querySelector(selector),start=performance.now();
        if(kind==='click')node.click();
        else{
          node.value=value;
          node.dispatchEvent(new Event('change',{bubbles:true}));
        }
        const done=()=>ready==='saved'?document.querySelector('.header-save').textContent==='저장됨':document.querySelector(ready);
        if(ready&&!done())await new Promise((resolve,reject)=>{
          const observer=new MutationObserver(()=>{
            if(done()){observer.disconnect();clearTimeout(timeout);resolve();}
          });
          const timeout=setTimeout(()=>{observer.disconnect();reject(new Error('Timed out: '+ready));},10000);
          observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
        });
        const workMs=performance.now()-start;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return {workMs,paintMs:performance.now()-start};
      },{kind,selector,value,ready});
      const tab=id=>'[data-sheet="'+id+'"]',active=id=>tab(id)+'[aria-selected=true]';
      await measure('unloadedDepartment',()=>run('click',tab('d2'),null,active('d2')));
      await measure('loadedDepartment',()=>run('click',tab('d1'),null,active('d1')));
      const input='[data-edit=allocation][data-teacher=d1-t0][data-section=d1-c0-g0-s0]';
      await frame.locator(input).focus();
      await measure('hoursInput',()=>run('change',input,'2'));
      assert.equal(await frame.locator(input).inputValue(),'2');
      const course='[data-edit=teacher-course][data-row=d1-t2-r1]';
      await frame.locator(course).focus();
      await measure('selectSubject',()=>run('change',course,'d1-c3','tr.teacher-row[data-teacher=d1-t2][data-course=d1-c3]'));
      await measure('addSubject',()=>run('click','[data-action=new-teacher-subject][data-id=d1-t2]',null,'tr.teacher-row[data-teacher=d1-t2][data-course=""]'));
      assert.equal(await frame.locator('.header-save').textContent(),'저장 전');
      await measure('save',()=>run('click','[data-action=save-sheet]',null,'saved'));
      await measure('allExcel',async()=>{
        const pending=page.waitForEvent('download'),before=performance.now();
        await frame.locator('[data-action=save-excel]').evaluate(node=>node.click());
        const download=await pending;
        assert.match(download.suggestedFilename(),/_전체\.xlsx$/);
        await download.path();
        return {workMs:performance.now()-before};
      });
      const iframe=await frame.evaluate(()=>({
        performance:window.ALLOCATION_PERFORMANCE.snapshot(),longTasks:window.fitBench.longTasks,
        resources:performance.getEntriesByType('resource').map(r=>({path:new URL(r.name).pathname,bytes:r.encodedBodySize,ms:r.duration})),
        nodes:document.querySelectorAll('*').length
      }));
      if(index===0){
        await writeFile(dir+'/'+label+'-profile.json',JSON.stringify({timings,api,iframe,profiles}));
      }else samples.push({timings,api,iframe});
      console.log(label+' '+index+'/'+iterations);
    }finally{await context.close();}
  }
  const percentile=(sorted,p)=>sorted[Math.ceil(sorted.length*p)-1];
  const summary=Object.fromEntries(Object.keys(samples[0].timings).map(name=>{
    const values=samples.map(s=>s.timings[name].workMs).sort((a,b)=>a-b),middle=Math.floor(values.length/2);
    const median=values.length%2?values[middle]:(values[middle-1]+values[middle])/2;
    return [name,{medianMs:+median.toFixed(2),p95Ms:+percentile(values,0.95).toFixed(2)}];
  }));
  const fixture={columns:48,departments:state.departments.length,teachers:state.teachers.length,courses:state.courses.length,groups:state.groups.length,assignments:state.assignments.length};
  await writeFile(dir+'/'+label+'.json',JSON.stringify({label,measuredAt:new Date().toISOString(),browser:browser.version(),channel:chromiumChannel,viewport:[1920,1080],fixture,summary,samples},null,2));
  console.table(summary);
}finally{await browser?.close();await h.close();}
