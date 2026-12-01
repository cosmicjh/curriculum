import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {demoState} from './fixtures/demo.js';
import * as C from '../shared/domain.js';
import {allocationExcel,allocationExcelName} from '../shared/excel.js';
import {currentFormModel,formReferences} from '../shared/print.js';

const {XLSX}=runInNewContext(await readFile('assets/xlsx.full.min.js','utf8')+'\n;({XLSX})');
const read=bytes=>XLSX.read(bytes,{type:'array',bookFiles:true,cellStyles:true});
const entry=(book,path)=>new TextDecoder().decode(book.files[path].content);

test('allocation Excel preserves values, merges, reference notes and print formatting',()=>{
  const state=demoState();
  C.rebuildGroup(state,'group-d1',2,3);
  C.addTeacherRow(state,'teacher-d1');
  state.teachers[0].isLead=true;
  state.unmapped.push({teacherId:'teacher-d1',deptId:'d1',sourceName:'가상 원본',grade:2,label:'2B',hours:1});
  state.departments[1].status='locked';
  const book=read(allocationExcel(state,state.departments,id=>id==='d1'));
  assert.deepEqual(Array.from(book.SheetNames),['가상국어','가상수학']);
  const sheet=book.Sheets['가상국어'],other=book.Sheets['가상수학'];
  assert.equal(sheet.A1.v,'가상국어 교과 시수배당');
  assert.equal(sheet.A2.v,'가상고등학교 · 2026학년도 1학기 · 입력 중 · 미저장 내용 포함');
  assert.equal(other.A2.v,'가상고등학교 · 2026학년도 1학기 · 관리자 확정');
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
  assert.match(sheet.A15.v,/2A1 3시간 \+ 2A2 3시간/);
  assert.match(sheet.A16.v,/실제 분반 미지정/);
  assert.match(sheet.A17.v,/과목 미연결 원본.*가상 원본/);

  const sheetXml=entry(book,'xl/worksheets/sheet1.xml');
  assert.match(sheetXml,/<pageSetUpPr fitToPage="1"/);
  assert.match(sheetXml,/<pageSetup [^>]*paperSize="9"[^>]*orientation="landscape"[^>]*fitToWidth="1"[^>]*fitToHeight="0"/);
  assert.match(sheetXml,/<pageMargins left="0.25" right="0.25"/);
  assert.match(sheetXml,/<pane xSplit="2" topLeftCell="C1"[^>]*state="frozen"/);
  assert.match(sheetXml,/<col min="1" max="1" width="18"/);
  assert.match(sheetXml,/<c r="C6" s="3"\/>/);
  assert.match(sheetXml,/<c r="I6" s="4">/);
  assert.match(sheetXml,/<c r="I11" s="4" t="inlineStr">/);
  const styleXml=entry(book,'xl/styles.xml');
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
  assert.equal(sheet.A2.v,'가상고등학교 · 2026학년도 1학기 · 제출 완료');
  assert.equal(sheet.A11.v,`=가상 & < > " ' _x000A_ 😀`);
  assert.equal(sheet.A11.t,'s');
  assert.equal(sheet.A11.f,undefined);
  const xml=entry(book,'xl/worksheets/sheet1.xml');
  assert.match(xml,/=가상 &amp; &lt; &gt; &quot; &apos; _x005F_x000A_ 😀/);
  assert.doesNotMatch(xml,/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  assert.equal(allocationExcelName(state.school,names[0]),'시수배당_2026_1학기_A[]_____.xlsx');
  assert.equal(allocationExcelName(state.school),'시수배당_2026_1학기_전체.xlsx');
});

test('allocation Excel preserves long references across multiple rows',()=>{
  const state=demoState();
  for(let index=0;index<500;index++){
    state.unmapped.push({teacherId:'teacher-d1',deptId:'d1',sourceName:'가상 원본 '.repeat(10)+index,grade:2,label:'2B',hours:1});
  }
  const [department]=state.departments;
  const [note]=formReferences(currentFormModel(state,department.id));
  assert.ok(note.length>32767);
  const sheet=read(allocationExcel(state,[department],()=>false)).Sheets[department.name];
  assert.equal(sheet.A13.v,'참고사항');
  const pieces=[];
  for(let row=14;sheet['A'+row];row++)pieces.push(sheet['A'+row].v);
  assert.ok(pieces.every(piece=>piece.length<32767));
  assert.equal(pieces.join(''),note);
});
