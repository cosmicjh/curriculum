import {storedZip} from '../course-allocation/shared/zip.js';
import {cleanXml} from '../course-allocation/shared/xml.js';

const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006';
const escape=value=>cleanXml(value).replace(/_(?=x[0-9a-f]{4}_)/gi,'_x005F_')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\r','&#13;');

function styles(hours){
  // Append the weekly total only in the display format, preserving the teacher name as the raw value.
  const formats=hours.map((n,i)=>`<numFmt numFmtId="${164+i}" formatCode="0;0;0;@&quot; · 주 ${n}시간&quot;"/>`);
  const cell=(font,fill,format=0)=>`<xf xfId="0" numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="1"
    applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
    <alignment horizontal="center" vertical="center" wrapText="1"/></xf>`;
  const colors=['FFD9D9D9','FFF2F2F2','FFE8E8E8'];
  return `<styleSheet xmlns="${main}">
    <numFmts count="${formats.length}">${formats.join('')}</numFmts>
    <fonts count="2"><font><sz val="11"/></font><font><b/><sz val="11"/></font></fonts>
    <fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      ${colors.map(rgb=>`<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/></patternFill></fill>`).join('')}</fills>
    <borders count="2"><border/><border>${['left','right','top','bottom'].map(side=>
      `<${side} style="thin"><color rgb="FFAAAAAA"/></${side}>`).join('')}</border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${4+hours.length}"><xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="0"/>
      ${cell(1,2)}${cell(0,0)}${cell(0,3)}${hours.map((_,i)=>cell(1,4,164+i)).join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
}

function worksheet({name,rows,widths},index,real,hours){
  const teacher=index===0,merges=index===1?['A1:F1']:[];
  // SheetJS uses six pixels per character and five pixels of padding.
  const cols=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${Math.round((w+5/6)*256)/256}" customWidth="1"/>`);
  let header=index===1?2:0;
  const data=rows.map((row,i)=>{
    const title=teacher&&row.length===1;
    let style=0;
    if(title){
      header=i+1;
      merges.push(`A${i+1}:F${i+1}`);
      const total=rows.slice(header+1,header+1+8).reduce((n,r)=>n+r.slice(1).filter(Boolean).length,0);
      if(!hours.includes(total))hours.push(total);
      style=4+hours.indexOf(total);
    }else if(i===header)style=1;
    const cells=row.map((value,j)=>{
      const address=`${String.fromCharCode(65+j)}${i+1}`;
      if(typeof value==='string'&&value.length>32767){
        throw new Error(`‘${name}’ 시트의 ${address} 셀이 32,767자를 초과해 엑셀을 내려받을 수 없습니다. 전체 결과는 result.json으로 내려받으세요.`);
      }
      const outside=teacher&&!style&&j>0&&!real[j-1].includes(i-header);
      const s=style||(outside?3:teacher?2:0);
      const attrs=`r="${address}" s="${s}"`;
      return typeof value==='number'?`<c ${attrs}><v>${value}</v></c>`:
        `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
    });
    const height=teacher&&row.length?` ht="${title?26:i===header?22:36}" customHeight="1"`:'';
    return `<row r="${i+1}"${height}>${cells.join('')}</row>`;
  });
  return `<worksheet xmlns="${main}">
    ${teacher?'<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>':''}
    <cols>${cols.join('')}</cols><sheetData>${data.join('')}</sheetData>
    ${merges.length?`<mergeCells count="${merges.length}">${merges.map(ref=>`<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`:''}
    ${teacher?'<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>':''}
  </worksheet>`;
}

export function writeXlsx(data,real){
  const hours=[];
  const sheets=data.map((sheet,i)=>[`xl/worksheets/sheet${i+1}.xml`,worksheet(sheet,i,real,hours)]);
  const relationship=(id,type,target)=>`<Relationship Id="rId${id}" Type="${rel}/${type}" Target="${target}"/>`;
  const rels=body=>`<Relationships xmlns="${pkg}/relationships">${body}</Relationships>`;
  const override=(path,type)=>`<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
  return storedZip([
    ['[Content_Types].xml',`<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${override('xl/workbook.xml','sheet.main')}${override('xl/styles.xml','styles')}
      ${sheets.map(([path])=>override(path,'worksheet')).join('')}
    </Types>`],
    ['_rels/.rels',rels(relationship(1,'officeDocument','xl/workbook.xml'))],
    ['xl/workbook.xml',`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>
      ${data.map(({name},i)=>`<sheet name="${name}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}
    </sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels',rels(sheets.map(([path],i)=>relationship(i+1,'worksheet',path.slice(3))).join('')+relationship(sheets.length+1,'styles','styles.xml'))],
    ['xl/styles.xml',styles(hours)],
    ...sheets
  ]);
}
