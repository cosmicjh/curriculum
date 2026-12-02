import {cp,writeFile,rm,readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import './build.mjs';
const root=resolve(import.meta.dirname,'..'),output=resolve(root,'.cache/pages-site');
if(output!==resolve(root,'.cache/pages-site'))throw Error('Invalid Pages output path');
await rm(output,{recursive:true,force:true,maxRetries:5,retryDelay:250});
await cp(resolve(root,'dist'),output,{recursive:true});
await rm(resolve(output,'_headers'),{force:true});
await rm(resolve(output,'solver.html'),{force:true});
await rm(resolve(output,'solver'),{recursive:true,force:true});
const apiBase='https://school-timetable.cosmicjh.workers.dev/api/';
const source=await Promise.all(['studyroom.js','studyroom-layout.js','studyroom-student.js','studyroom.css','ui.css','font.css','app.js','navigation.js','allocations.js','allocation-import.js','allocation-roster.css','course-focus.css','transport.js','assets.js','import.js','password.js','style.css','xlsx.full.min.js','html2canvas.min.js'].map(name=>readFile(resolve(output,'assets',name),'utf8')));
for(const name of ['timetable-ui.woff2','pretendard.woff2'])source.push(createHash('sha256').update(await readFile(resolve(output,'assets',name))).digest('hex'));
source.push(...await Promise.all(['app.js','view.html'].map(name=>readFile(resolve(output,'class-swap',name),'utf8'))));
for(const file of (await readdir(resolve(output,'section-assignment'))).sort())source.push(await readFile(resolve(output,'section-assignment',file),'utf8'));
const course=resolve(output,'course-allocation');
source.push(await readFile(resolve(course,'view.html'),'utf8'));
for(const file of (await readdir(resolve(course,'assets'))).sort())source.push(await readFile(resolve(course,'assets',file),'utf8'));
for(const file of (await readdir(resolve(course,'shared'))).sort())source.push(await readFile(resolve(course,'shared',file),'utf8'));
const version=createHash('sha256').update(source.map(s=>s.replaceAll('\r\n','\n')).join('\n')+apiBase).digest('hex').slice(0,12);
await writeFile(resolve(output,'config.js'),"window.TIMETABLE_CONFIG="+JSON.stringify({schoolName:'첨단고등학교',apiBase,assetVersion:version})+';\n');
// A previously cached Apps Script/redirect client must not replace this release.
for(const name of ['index.html','student.html','teacher.html','admin.html','studyroom-student.html']){
 const file=resolve(output,name),html=await readFile(file,'utf8');
 await writeFile(file,html.replace(/(\b(?:src|href)="(?:\.\/)?(?:config\.js|assets\/[^"?]+\.(?:js|css)))(?:\?[^"#]*)?(?=")/g,'$1?v='+version));
}
const sectionView=resolve(output,'section-assignment/view.html');
await writeFile(sectionView,(await readFile(sectionView,'utf8')).replace(/.css(?=")/g,'.css?v='+version));
const swapView=resolve(output,'class-swap/view.html');
await writeFile(swapView,(await readFile(swapView,'utf8')).replace('href="assets/ui.css"','href="assets/ui.css?v='+version+'"'));
await writeFile(resolve(course,'view.html'),(await readFile(resolve(course,'view.html'),'utf8')).replace(/(\.\.\/assets\/(?:ui|font)\.css)(?=")/g,'$1?v='+version));
await writeFile(resolve(output,'.nojekyll'),'');
await writeFile(resolve(output,'404.html'),'<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>교육과정 편성·운영 지원 도구</title><p>페이지를 찾을 수 없습니다. <a href="/curriculum/">교육과정 편성·운영 지원 도구로 이동</a></p></html>');
console.log('GitHub Pages application build complete: .cache/pages-site/');
