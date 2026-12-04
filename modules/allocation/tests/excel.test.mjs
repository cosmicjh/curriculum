import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {demoState} from './fixtures/demo.js';
import {scaleState} from './fixtures/scale.js';
import * as C from '../shared/domain.js';
import {allocationExcel,allocationExcelName} from '../shared/excel.js';
import {currentFormModel,formReferences} from '../shared/print.js';

const {XLSX}=runInNewContext(await readFile('assets/xlsx.full.min.js','utf8')+'\n;({XLSX})');
const read=bytes=>XLSX.read(bytes,{type:'array',bookFiles:true,cellStyles:true});
const entry=(book,path)=>new TextDecoder().decode(book.files[path].content);
const worksheetXml=book=>entry(book,'xl/worksheets/sheet1.xml');
function noteBodies(sheet,heading){
  const merges=Array.from(sheet['!merges']);
  const start=merges.findIndex(range=>sheet['A'+(range.s.r+1)]?.v===heading);
  assert(start>=0,heading);
  const following=merges.slice(start+1);
  const end=following.findIndex(range=>sheet['A'+(range.s.r+1)]?.v==='요청사항');
  return (end<0?following:following.slice(0,end)).map(range=>{
    const address=XLSX.utils.encode_cell(range.s);
    assert.equal(range.s.c,0);
    assert.equal(range.e.c,XLSX.utils.decode_range(sheet['!ref']).e.c);
    const heights=[];
    for(let index=range.s.r;index<=range.e.r;index++){
      const height=sheet['!rows'][index]?.hpt;
      assert(height>0&&height<=409);
      heights.push(height);
    }
    return {range,address,text:sheet[address]?.v??'',heights};
  });
}

test('allocation Excel preserves values, merges, reference notes and print formatting',()=>{
  const state=demoState();
  C.rebuildGroup(state,'group-d1',2,3);
  C.addTeacherRow(state,'teacher-d1');
  state.teachers[0].isLead=true;
  state.unmapped.push({teacherId:'teacher-d1',deptId:'d1',sourceName:'가상 원본',grade:2,label:'2B',hours:1});
  state.departments[0].request='가상 요청 <검토>\n둘째 줄 & 확인';
  state.departments[1].status='locked';
  const book=read(allocationExcel(state,state.departments,id=>id==='d1'));
  assert.deepEqual(Array.from(book.SheetNames),['가상국어','가상수학']);
  const sheet=book.Sheets['가상국어'],other=book.Sheets['가상수학'];
  assert.equal(sheet.A1.v,'가상국어 교과 시수배당표');
  assert.equal(sheet.A2.v,'가상고등학교 · 2026학년도 1학기 · 미저장 내용 포함');
  assert.equal(other.A2.v,'가상고등학교 · 2026학년도 1학기');
  assert.equal(sheet.C4.v,'1학년');
  assert.equal(sheet.I5.v,'2A');
  assert.equal(sheet.B6.v,'가상국어 과목');
  assert.equal(sheet.I6.v,6);
  assert.equal(sheet.I6.t,'n');
  assert.equal(sheet.O6.v,6);
  assert.equal(sheet.O6.t,'n');
  assert.equal(sheet.A11.v,'가상교사1 (부장)');
  assert.equal(sheet.B11.v,'가상국어 과목 (2학년)');
  assert.equal(sheet.I11.v,'3*');
  assert.equal(sheet.I11.t,'s');
  assert.equal(sheet.O11.v,4);
  assert.equal(sheet.O11.t,'n');
  assert.equal(other.I11.v,3);
  assert.equal(other.I11.t,'n');
  const merges=Array.from(sheet['!merges'],range=>XLSX.utils.encode_range(range));
  for(const ref of ['C4:F4','G4:J4','A11:A12','O11:O12'])assert.ok(merges.includes(ref),ref);
  assert.equal(sheet.A14.v,'참고사항');
  const [notes]=noteBodies(sheet,'참고사항');
  const lines=notes.text.split('\n');
  assert.equal(lines.length,3);
  assert.match(lines[0],/2A1 3시간 \+ 2A2 3시간/);
  assert.match(lines[1],/실제 분반 미지정/);
  assert.match(lines[2],/과목 미연결 원본.*가상 원본/);
  assert(merges.includes('A15:O15'));
  assert(notes.heights[0]>=3*16);
  assert.equal(sheet.A16.v,'요청사항');
  const requests=noteBodies(sheet,'요청사항');
  assert.equal(requests.length,1);
  assert.equal(requests[0].text,state.departments[0].request);
  assert(merges.includes('A17:O17'));
  assert(requests[0].heights[0]>=32);
  assert.equal(other.A13.v,'요청사항');
  const empty=noteBodies(other,'요청사항');
  assert.equal(empty.length,1);
  assert.equal(empty[0].text,'');
  assert(empty[0].heights[0]>=32);

  const sheetXml=worksheetXml(book);
  assert.match(sheetXml,/<pageSetUpPr fitToPage="1"/);
  assert.match(sheetXml,/<pageSetup [^>]*paperSize="9"[^>]*orientation="landscape"[^>]*fitToWidth="1"[^>]*fitToHeight="0"/);
  assert.match(sheetXml,/<pageMargins left="0.25" right="0.25"/);
  assert.doesNotMatch(sheetXml,/<pane\b/);
  assert.match(sheetXml,/<col min="1" max="1" width="10"/);
  assert.match(sheetXml,/<c r="A15" s="6" t="inlineStr">/);
  assert.match(sheetXml,/<c r="A17" s="6" t="inlineStr">/);
  for(const address of ['B6','A11','B11'])assert.match(sheetXml,new RegExp(`<c r="${address}" s="7" t="inlineStr">`));
  assert.match(sheetXml,/<c r="C6" s="3"\/>/);
  assert.match(sheetXml,/<c r="I6" s="4">/);
  assert.match(sheetXml,/<c r="I11" s="4" t="inlineStr">/);
  const styleXml=entry(book,'xl/styles.xml');
  assert.match(styleXml,/<alignment horizontal="left" vertical="top" wrapText="1"\/>/);
  assert.match(styleXml,/<alignment horizontal="center" vertical="center" shrinkToFit="1"\/>/);
  assert.match(styleXml,/<left style="thin"/);
  assert.match(styleXml,/<xf [^>]*borderId="1"[^>]*applyBorder="1"/);
  for(const color of ['FFE4E4E4','FFD6D6D6','FFECECEC'])assert.ok(styleXml.includes('rgb="'+color+'"'));
});

test('allocation Excel normalizes sheet and file names and writes safe inline XML',()=>{
  const state=demoState(),long='긴'.repeat(30);
  const names=['A[]:*?/\\','a_______'," ' ' ",'\u0000\u001f',long+'😀이후',long+'😀',`가상 & < > " ' _x0041_`,'History'];
  state.departments=names.map((name,index)=>({id:'d'+(index+1),name,status:'submitted'}));
  state.teachers[0].name=`=가상 & < > " ' _x000A_\u0000\u000b\uD800 😀`;
  const book=read(allocationExcel(state,state.departments,()=>false));
  assert.deepEqual(Array.from(book.SheetNames),['A_______','a_______ (2)','교과군 3','교과군 4',long,'긴'.repeat(27)+' (2)',names[6],'History (2)']);
  assert.ok(book.SheetNames.every(name=>name.length<=31&&!/[\[\]:*?/\\]/.test(name)));
  const sheet=book.Sheets['A_______'];
  assert.equal(sheet.A2.v,'가상고등학교 · 2026학년도 1학기');
  assert.equal(sheet.A11.v,`=가상 & < > " ' _x000A_ 😀`);
  assert.equal(sheet.A11.t,'s');
  assert.equal(sheet.A11.f,undefined);
  const xml=entry(book,'xl/worksheets/sheet1.xml');
  assert.match(xml,/=가상 &amp; &lt; &gt; &quot; &apos; _x005F_x000A_ 😀/);
  assert.doesNotMatch(xml,/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  assert.equal(allocationExcelName(state.school,names[0]),'시수배당_2026_1학기_A[]_____.xlsx');
  assert.equal(allocationExcelName(state.school),'시수배당_2026_1학기_전체.xlsx');
});

test('allocation Excel merges multiple rows for tall reference and request cells',()=>{
  const state=demoState(),[department]=state.departments;
  for(let index=0;index<70;index++){
    state.unmapped.push({teacherId:'teacher-d1',deptId:'d1',sourceName:'가상 원본 '.repeat(10)+index,grade:2,label:'2B',hours:1});
  }
  department.request=Array.from({length:50},(_,index)=>'가상 확인 항목 '+(index+1)).join('\n');
  const book=read(allocationExcel(state,[department],()=>false));
  const sheet=book.Sheets[department.name],xml=worksheetXml(book);
  for(const [heading,text] of [['참고사항',formReferences(currentFormModel(state,department.id)).join('\n')],['요청사항',department.request]]){
    const bodies=noteBodies(sheet,heading);
    assert.equal(bodies.length,1);
    const [{range,address,heights}]=bodies;
    assert.equal(bodies[0].text,text);
    assert(heights.length>1);
    assert(heights.reduce((sum,height)=>sum+height,0)>409);
    assert(xml.includes(`<mergeCell ref="${XLSX.utils.encode_range(range)}"/>`));
    assert(xml.includes(`<c r="${address}" s="6" t="inlineStr">`));
  }
});

test('allocation Excel preserves all note text across Excel cell limits',()=>{
  const state=demoState();
  C.rebuildGroup(state,'group-d1',2,3);
  for(let index=0;index<500;index++){
    state.unmapped.push({teacherId:'teacher-d1',deptId:'d1',sourceName:'가상 원본 '.repeat(10)+index,grade:2,label:'2B',hours:1});
  }
  const [department]=state.departments;
  department.request='가상 확인\n'.repeat(254)+'마지막 줄';
  const note=formReferences(currentFormModel(state,department.id)).join('\n');
  assert.ok(note.length>32767);
  const sheet=read(allocationExcel(state,[department],()=>false)).Sheets[department.name];
  assert.equal(sheet.A13.v,'참고사항');
  for(const [heading,text] of [['참고사항',note],['요청사항',department.request]]){
    const pieces=noteBodies(sheet,heading).map(body=>body.text);
    assert(pieces.length>1);
    assert(pieces[0].endsWith('\n'));
    assert(pieces.every(piece=>piece.length<=32767&&piece.split('\n').length-1<=253));
    assert.equal(pieces.join(''),text);
  }
});

test('allocation Excel keeps a full 48-class sheet within 1800 estimated pixels',()=>{
  const state=scaleState(2);
  Object.assign(state.school.grades[0],{classCount:12,movingCount:4});
  const book=read(allocationExcel(C.assertState(state),state.departments,()=>false));
  for(const [index,name] of book.SheetNames.entries()){
    const widths=[...entry(book,`xl/worksheets/sheet${index+1}.xml`).matchAll(/<col min="(\d+)" max="(\d+)" width="([\d.]+)"/g)]
      .map(match=>match.slice(1).map(Number));
    assert.deepEqual(widths,[[1,1,10],[2,2,18],[3,50,3.875],[51,51,5]]);
    assert(widths.reduce((sum,[min,max,width])=>sum+(max-min+1)*(width*7+5),0)<=1800);
    assert(widths[2][2]*7>=21,'class columns have room for at least three digit-width glyphs');
    assert.equal(book.Sheets[name].N5.v,'12');
    assert.equal(book.Sheets[name].AC5.v,'2A');
    assert.equal(book.Sheets[name].AY4.v,'합계');
  }
});
