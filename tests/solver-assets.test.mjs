import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import '../scripts/build.mjs';
const {workbookData,teacherRows,makeWorkbook}=await import('../dist/solver/excel.js');

test('friendly controls serialize the existing solver option and run-setting format',async()=>{
  const {readRunSettings}=await import('../dist/solver/app.js');
  const values=xs=>xs.map(value=>({value}));
  const row=xs=>({querySelectorAll:()=>values(xs)});
  const block=(name,cells)=>({querySelector:()=>({value:name}),querySelectorAll:()=>values(cells)});
  const dependent={querySelector:()=>({value:'주과목'}),querySelectorAll:()=>values(['따르는 과목','다른 과목'])};
  const selections={
    'input[name="buja"]:checked':values(['가상부장']),
    'input[name="gangsa"]:checked':values(['가상강사','다른강사']),
    '[data-gangsa-days]':[{dataset:{teacher:'가상강사'},value:'3'},{dataset:{teacher:'다른강사'},value:'0'},{dataset:{teacher:'선택 해제'},value:'2'}],
    '[data-pair] select':values(['과목 하나','', '과목 둘']),
    '[data-policy-rule]':[{dataset:{policyRule:'leadFridayFirst'},value:'false'},{dataset:{policyRule:'dailyMin'},value:'true'}],
    '[data-dependent]':[dependent],
    '[data-non-overlap]':[block('school',['실습','진로']),block('grade',[]),block('grade',['진로'])],
    '#exceptSubjects input:checked':values(['진로']),
    '#splitSubjects input:checked':values(['실습']),
    '#firstLastDays select':values(['1','3','2','5']),
    '#dailyMin select':values(['1']),
    '#dailyMax select':values(['4','5','3','5','6']),
    '[data-teacher-row]':[{
      ...block('가상부장',['1,2']),
      querySelectorAll:selector=>values(selector==='[data-day-hours]'?['','1','0','','']:['1,2']),
    }],
    '[data-fixed]':[{querySelectorAll:sel=>values(sel==='select'?['3','진로']:['1,2','4,7'])}],
    '[data-block]':[block('2A',['1,2','4,7']),block('2A',['1,2','3,3']),block('',[])],
  };
  const numbers={over4:'0',run3:'3',lunch:'6',firstlast:'10',startLimit:'0',limit1:'1800',limit2:'600',limit3:'120',workers:'4'};
  const root={querySelectorAll:selector=>selections[selector],querySelector:selector=>({'#calendar':row(['1,2','3,3','4,7']),'#leadExclusion':row(['4,7']),'#splitSubjects':{hasAttribute:()=>false}}[selector]??{value:numbers[selector.slice(1)]})};
  assert.deepEqual(readRunSettings(root),{options:{buja:['가상부장'],gangsa:['가상강사','다른강사'],rules:{leadFridayFirst:false,dailyMin:true},calendar:[[1,2],[3,3],[4,7]],leadExclusion:{cells:[[4,7]],exceptSubjects:['진로']},firstLastDays:{first:[1,3],last:[2,5]},dailyMin:1,dailyMax:[4,5,3,5,6],splitSubjects:['실습'],fixedPlacements:[{grade:'3',subject:'진로',cells:[[1,2],[4,7]]}],teacherAvailability:{가상부장:[[1,2]]},teacherDayHours:{가상부장:[null,1,0,null,null]},weights:{over4:0,run3:3,lunch:6,firstlast:10},pairAllowList:['과목 하나','과목 둘'],gangsaDayCount:{가상강사:3},dependents:[{subject:'주과목',follows:['따르는 과목','다른 과목']}],nonOverlapGroups:[{scope:'school',subjects:['실습','진로']},{scope:'grade',subjects:[]},{scope:'grade',subjects:['진로']}],blockTimeBan:{'2A':[[1,2],[4,7],[3,3]]},startLimit:0},limits:[1800,600,120],workers:4});
});

test('only CP-SAT runtimes ship, the server excludes browser solvers, and headers are scoped',async()=>{
  const files=(await readdir('dist/solver/lib',{recursive:true})).map(f=>f.replaceAll('\\','/'));
  assert.deepEqual(files.filter(f=>f.endsWith('.wasm')).sort(),['wasm/cp_sat_runtime.wasm','wasm/cp_sat_runtime_asyncify.wasm']);
  assert(files.includes('browser/cp-sat.js'));assert(!files.some(f=>/routing|mathopt|mp_solver|pdlp/.test(f)));
  assert.match(await readFile('dist/solver/lib/LICENSE-Apache-2.0.txt','utf8'),/Apache License/);
  assert.match(await readFile('dist/solver/lib/NOTICE.txt','utf8'),/or-tools-wasm 1\.0\.0/);
  assert.match(await readFile('dist/solver.html','utf8'),/href="solver\/style\.css"><link rel="stylesheet" href="solver\/settings\.css"/);
  for(const file of ['solver/settings.css','solver/xlsx.js','course-allocation/shared/zip.js','course-allocation/shared/xml.js','course-allocation/shared/timetable-rules.js','course-allocation/shared/timetable-diagnosis.js','course-allocation/shared/timetable-cause-finder.js']){
    assert((await readFile('dist/'+file)).length>0,file);
  }
  const headers=await readFile('dist/_headers','utf8');
  assert.equal((headers.match(/Cross-Origin-Opener-Policy/g)||[]).length,3);
  assert.match(headers,/\/solver\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp/);
  assert.match(headers,/\/solver\.html\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp/);
  assert.match(headers,/\/solver\/\*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp/);
});

test('Excel retains real-time fourth periods, negative scores, summary text and column widths',()=>{
  const model={teachers:['=가상교사']},result={BAN_PLACE:[{t:'=가상교사',g:'2',d:1,p:4,cls:'1',sub:'=가상과목'},{t:'=가상교사',g:'3',d:1,p:4,cls:'2',sub:'다른과목'}],SEC_PLACE:[],UNPLACED:[],blockSlots:[],adoptedStage:'2.5',scores:{'=가상교사':-3},options:{pairAllowList:[],gangsaDayCount:{"가상'강사":2}},checker:{status:'검증 통과',errors:[]},status:'SUCCESS',stages:[{stage:'1',status:'OPTIMAL'}]};
  const rows=teacherRows('=가상교사',result);assert.equal(rows[4][2],'1 =가상과목');assert.equal(rows[5][2],'2 다른과목');
  const sheets=workbookData(model,result);assert.deepEqual(sheets.map(s=>s.widths),[[14,18,18,18,18,18],[6,18,18,18,18,18],[8,8,6,8,10,22,12],[24,32]]);
  assert.deepEqual(sheets[0].rows[0],['=가상교사']);
  const summary=new Map(sheets[3].rows);assert.equal(summary.get('최고 교사 불편 점수'),-3);assert.equal(summary.get('총 불편 점수'),-3);
  assert.equal(summary.get('강사 출근일수'),'{"가상\'강사": 2}');assert.equal(summary.get('단계 1'),'{"stage": "1", "status": "OPTIMAL"}');
});


const scope={};
runInNewContext(await readFile('assets/xlsx.full.min.js','utf8'),scope);
const {XLSX}=scope;

test('styled workbook preserves raw values and distinguishes free and unavailable periods',()=>{
  const teacher='=가상 & 교사',model={teachers:[teacher,'다른교사']};
  const result={options:{calendar:[[0,2],[1,2]],pairAllowList:[],gangsaDayCount:{}},status:'SUCCESS',
    BAN_PLACE:[{t:teacher,cls:'1',sub:'<반수업>',g:'1',d:0,p:2}],
    SEC_PLACE:[{t:teacher,g:'2',block:'A',div:'A1',sub:'선택',d:1,p:2}]};
  const bytes=makeWorkbook(model,result),xml=new TextDecoder().decode(bytes);
  const wb=XLSX.read(bytes,{type:'array',cellStyles:true,cellNF:true});
  const expected=workbookData(model,result);
  assert.deepEqual([...wb.SheetNames],expected.map(sheet=>sheet.name));
  for(const {name,rows} of expected){
    const sheet=wb.Sheets[name];
    rows.forEach((row,i)=>row.forEach((value,j)=>{
      assert.equal(sheet[XLSX.utils.encode_cell({r:i,c:j})]?.v??'',value);
    }));
    assert.equal(sheet[name==='교사별 시간표'?'A2':name==='이동수업 배치표'?'A3':'A1'].s.fgColor.rgb,'D9D9D9');
  }
  const sheet=wb.Sheets['교사별 시간표'];
  assert.equal(sheet.A1.f,undefined);
  assert.match(sheet.A1.z,/주 2시간/);
  assert.match(sheet.A12.z,/주 0시간/);
  assert.equal(sheet.B3.s.fgColor.rgb,'F2F2F2');
  assert.equal(sheet.B15.s.patternType,'none');
  assert.match(xml,/<b\/>/);
  assert.match(xml,/<left style="thin"/);
  assert.match(xml,/wrapText="1"/);
  assert.match(xml,/orientation="landscape" fitToWidth="1"/);
});

test('Excel preserves 32,767 characters and rejects 32,768 before download',()=>{
  const model={teachers:['가상교사']},options={pairAllowList:[],gangsaDayCount:{},note:''};
  const result={options,status:'SUCCESS'};
  const optionText=()=>workbookData(model,result)[3].rows.at(-1)[1];
  options.note='&'.repeat(32767-optionText().length);
  const sheet=XLSX.read(makeWorkbook(model,result),{type:'array'}).Sheets['검증 요약'];
  assert.equal(sheet.B10.v.length,32767);
  assert.equal(sheet.B10.v,optionText());
  options.note+='가';
  assert.throws(()=>makeWorkbook(model,result),/검증 요약.*B10.*32,767자/);
  assert.throws(()=>makeWorkbook({teachers:['가'.repeat(32768)]},result),/교사별 시간표.*A1.*32,767자/);
});

test('Excel displays configured cells and records changed calendar and options',()=>{
  const result={
    options:{calendar:[[0,1],[2,5]],dailyMin:1,pairAllowList:[],gangsaDayCount:{}},
    blockSlots:[{g:'3',block:'3A',d:0,p:1},{g:'3',block:'3B',d:2,p:5},{g:'3',block:'3C',d:2,p:4}],
    SEC_PLACE:[{g:'3',t:'가상교사',block:'3A',div:'3A1',sub:'선택',d:0,p:1}],
  };
  const [teacher,blocks,,summary]=workbookData({teachers:['가상교사']},result);
  assert.equal(teacher.rows[2][1],'33A 선택');
  assert.equal(blocks.rows[3][1],'3A');
  assert.equal(blocks.rows[7][3],'3B');
  assert.equal(blocks.rows[6][3],'');
  assert.deepEqual(JSON.parse(new Map(summary.rows).get('옵션')),result.options);
});
