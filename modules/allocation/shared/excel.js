import {currentFormModel,formReferences,wrapText} from './print.js';
import {storedZip} from './zip.js';
import {cleanXml} from './xml.js';

const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationships='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs='http://schemas.openxmlformats.org/package/2006';
const spreadsheetType='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const xml=body=>'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+body;
const escape=value=>cleanXml(value).replace(/_(?=x[0-9a-f]{4}_)/gi,'_x005F_').replace(/[&<>"'\r]/g,ch=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;','\r':'&#13;'
}[ch]));

export function allocationExcelName({year,semester},department='전체'){
  const name=cleanXml(department).replace(/[<>:"/\\|?*\t\n\r]/g,'_');
  return `시수배당_${year}_${semester}학기_${name}.xlsx`;
}

function sheetNames(departments){
  const used=new Set(['HISTORY']);
  function truncate(name,length){
    return name.slice(0,length).replace(/[\uD800-\uDBFF]$/,'').replace(/^[\s']+|[\s']+$/g,'');
  }
  return departments.map(({name},index)=>{
    const base=cleanXml(name).replace(/[\[\]:*?/\\\t\n\r]/g,'_');
    const initial=truncate(base,31)||`교과군 ${index+1}`;
    let candidate=initial;
    for(let number=2;used.has(candidate.toUpperCase());number++){
      const suffix=` (${number})`;
      candidate=truncate(initial,31-suffix.length)+suffix;
    }
    used.add(candidate.toUpperCase());
    return candidate;
  });
}

function columnName(index){
  let name='';
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name;
  return name;
}

const style={normal:0,cell:1,header:2,unavailable:3,split:4,title:5,note:6,label:7};
const excelCharWidth=ch=>ch.codePointAt(0)>127||/[MWmw@%&]/.test(ch)?2:1;
const styles=xml(`<styleSheet xmlns="${main}">
  <fonts count="3">
    <font><sz val="10"/><name val="맑은 고딕"/></font>
    <font><b/><sz val="10"/><name val="맑은 고딕"/></font>
    <font><b/><sz val="16"/><name val="맑은 고딕"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    ${['E4E4E4','D6D6D6','ECECEC'].map(color=>`<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`).join('')}
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>${['left','right','top','bottom'].map(side=>`<${side} style="thin"><color rgb="FF999999"/></${side}>`).join('')}<diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    ${[[0,0],[1,2],[0,3],[0,4]].map(([font,fill])=>`<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"${font?' shrinkToFit="1"':''}/></xf>`).join('')}
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" shrinkToFit="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);

function* noteCells(text){
  // Excel limits each cell to 32,767 characters and 253 line feeds.
  let start=0;
  do{
    let end=Math.min(text.length,start+32767);
    let lineFeed=text.indexOf('\n',start);
    for(let count=0;count<253&&lineFeed!==-1&&lineFeed<end;count++){
      lineFeed=text.indexOf('\n',lineFeed+1);
    }
    if(lineFeed!==-1)end=Math.min(end,lineFeed);
    if(end<text.length){
      const afterLine=text.lastIndexOf('\n',end-1)+1;
      if(afterLine>start)end=afterLine;
      else if(/[\uD800-\uDBFF]/.test(text[end-1])||text[end-1]==='\r'&&text[end]==='\n')end--;
    }
    yield text.slice(start,end);
    start=end;
  }while(start<text.length);
}

function worksheet(model){
  const {columns}=model,last=columns.length+2,rows=[],merges=[];
  const widths=[[1,1,10],[2,2,18],...(columns.length?[[3,last,3.875]]:[]),[last+1,last+1,5]];
  const noteWidth=widths.reduce((sum,[min,max,width])=>sum+(max-min+1)*width,0);
  const merge=(first,top,end,bottom=top)=>{
    if(first!==end||top!==bottom)merges.push(`${columnName(first)}${top}:${columnName(end)}${bottom}`);
  };
  function row(values=[],defaultStyle=style.cell,height){
    const number=rows.length+1;
    const cells=values.map((entry,index)=>{
      const [value,cellStyle]=Array.isArray(entry)?entry:[entry,defaultStyle];
      const attrs=`r="${columnName(index)}${number}" s="${cellStyle}"`;
      if(value==null||value==='')return `<c ${attrs}/>`;
      if(typeof value==='number')return `<c ${attrs}><v>${value}</v></c>`;
      return `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
    });
    rows.push(`<row r="${number}"${height?` ht="${height}" customHeight="1"`:''}>${cells.join('')}</row>`);
  }
  function fullRow(value,cellStyle,height,rowCount=1){
    const number=rows.length+1;
    const values=Array(last+1).fill(null);values[0]=value;
    row(values,cellStyle,height);
    for(let index=1;index<rowCount;index++)row([],cellStyle,height);
    merge(0,number,last,number+rowCount-1);
  }
  function headers(first,second){
    const number=rows.length+1,band=Array(last+1).fill(null);
    band[0]=first;band[1]=second;band[last]='합계';
    for(const index of [0,1,last])merge(index,number,index,number+1);
    for(let start=0;start<columns.length;){
      const {grade}=columns[start];
      let end=start+1;
      while(columns[end]?.grade===grade)end++;
      band[start+2]=`${grade}학년`;
      merge(start+2,number,end+1);
      start=end;
    }
    row(band,style.header);
    row([null,null,...columns.map(col=>col.caption),null],style.header);
  }

  fullRow(`${model.department} 교과 시수배당표`,style.title,24);
  const info=[model.school,`${model.year}학년도 ${model.semester}학기`,model.unsaved?'미저장 내용 포함':''];
  fullRow(info.filter(Boolean).join(' · '),style.normal);
  row();
  headers('학년','개설 과목');
  for(const plan of model.plans){
    const values=plan.hours.map((hours,index)=>[hours,plan.split[index]?style.split:columns[index].grade!==plan.grade?style.unavailable:style.cell]);
    row([`${plan.grade}학년`,[plan.name,style.label],...values,plan.total]);
  }
  row();
  fullRow('교사별 시수 배분',style.header);
  headers('교사명','담당 과목');
  for(const teacher of model.teachers){
    const start=rows.length+1,end=start+teacher.rows.length-1;
    merge(0,start,0,end);merge(last,start,last,end);
    teacher.rows.forEach((entry,index)=>{
      const values=entry.values.map(value=>[
        value.pending?value.hours+'*':value.hours,
        value.split?style.split:value.unavailable?style.unavailable:style.cell
      ]);
      const name=teacher.isLead?teacher.name+' (부장)':teacher.name;
      row([[index===0?name:null,style.label],[entry.name,style.label],...values,index===0?teacher.total:null]);
    });
  }
  function noteSection(heading,content,minLines=1){
    fullRow(heading,style.header);
    for(const text of noteCells(cleanXml(content))){
      // Estimate wrapping in digit widths using the merged columns and a 16 pt line height.
      const lines=wrapText(text,noteWidth,excelCharWidth).length;
      const height=16*Math.max(minLines,lines)+4;
      const rowCount=Math.ceil(height/409);
      fullRow(text,style.note,Math.ceil(height/rowCount),rowCount);
    }
  }
  const notes=formReferences(model);
  row();
  if(notes.length)noteSection('참고사항',notes.join('\n'));
  noteSection('요청사항',model.request,2);
  return xml(`<worksheet xmlns="${main}">
    <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <cols>${widths.map(([min,max,width])=>`<col min="${min}" max="${max}" width="${width}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${rows.join('')}</sheetData>
    <mergeCells count="${merges.length}">${merges.map(ref=>`<mergeCell ref="${ref}"/>`).join('')}</mergeCells>
    <pageMargins left="0.25" right="0.25" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
  </worksheet>`);
}

export function allocationExcel(state,departments,isUnsaved){
  const names=sheetNames(departments);
  const sheets=departments.map((department,index)=>{
    const model=currentFormModel(state,department.id,isUnsaved(department.id));
    return [`xl/worksheets/sheet${index+1}.xml`,worksheet(model)];
  });
  const relationship=(id,type,target)=>`<Relationship Id="rId${id}" Type="${relationships}/${type}" Target="${target}"/>`;
  const rels=body=>xml(`<Relationships xmlns="${packageNs}/relationships">${body}</Relationships>`);
  const override=(part,type)=>`<Override PartName="/${part}" ContentType="${spreadsheetType}${type}+xml"/>`;
  return storedZip([
    ['[Content_Types].xml',xml(`<Types xmlns="${packageNs}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${override('xl/workbook.xml','sheet.main')}${override('xl/styles.xml','styles')}
      ${sheets.map(([path])=>override(path,'worksheet')).join('')}
    </Types>`)],
    ['_rels/.rels',rels(relationship(1,'officeDocument','xl/workbook.xml'))],
    ['xl/workbook.xml',xml(`<workbook xmlns="${main}" xmlns:r="${relationships}">
      <bookViews><workbookView/></bookViews>
      <sheets>${names.map((name,index)=>`<sheet name="${escape(name)}" sheetId="${index+1}" r:id="rId${index+1}"/>`).join('')}</sheets>
    </workbook>`)],
    ['xl/_rels/workbook.xml.rels',rels(sheets.map(([path],index)=>relationship(index+1,'worksheet',path.slice(3))).join('')+relationship(sheets.length+1,'styles','styles.xml'))],
    ['xl/styles.xml',styles],
    ...sheets
  ]);
}
