import * as A from './auth.js';
import * as S from './storage.js';
import * as D from './studyroom-domain.js';
import {digest} from './crypto.js';
const uid=()=>crypto.randomUUID(),iso=()=>new Date().toISOString();
const schedulesSQL='SELECT * FROM sr_schedules WHERE term_id=? ORDER BY effective_date DESC,version DESC';
const schedules=(db,ctx)=>db.all(schedulesSQL,ctx.term);
const currentRule=(db,ctx,now)=>db.prepare('SELECT * FROM sr_schedules WHERE term_id=? AND effective_date<=? ORDER BY effective_date DESC,version DESC LIMIT 1',ctx.term,D.localTime(now).date);
const policyQuery=(db,ctx)=>db.prepare('SELECT coalesce((SELECT enabled FROM sr_term_policy WHERE term_id=?),0) AS enabled, coalesce((SELECT seconds FROM sr_refresh_intervals WHERE term_id=?),30) AS refresh_seconds',ctx.term,ctx.term);
const policyData=row=>({enabled:Boolean(row.enabled),refreshSeconds:row.refresh_seconds});
const state=db=>db.first('SELECT * FROM sr_state WHERE id=1');
const layoutStateSQL='SELECT s.*, l.version AS layoutVersion, l.layout FROM sr_state s CROSS JOIN (SELECT version,layout FROM sr_layouts ORDER BY version DESC LIMIT 1) l WHERE s.id=1';
function requireLayout(st){
 if(!st)A.fail(409,'LAYOUT_UNAVAILABLE','좌석 배치가 준비되지 않았습니다. 관리자에게 문의하세요.');
 return st;
}
const layoutState=async db=>requireLayout(await db.first(layoutStateSQL));
const layoutData=st=>({layoutVersion:st.layoutVersion,layout:JSON.parse(st.layout)});
function requireSeat(st,id){
 if(!JSON.parse(st.layout).seats.some(s=>s.id===id))A.fail(409,'SEAT_UNKNOWN','없는 좌석입니다. 교사에게 확인하세요.');
}
const enabled=async(db,ctx)=>Boolean((await db.first('SELECT enabled FROM sr_term_policy WHERE term_id=?',ctx.term))?.enabled);
const recordColumns=['id','session_id','person_id','term_id','student_id','student_number','name','seat','state','first_at','last_at','confirmed_by','confirmed_name','confirmed_at','version','note'];
function saveRecord(db,r){return db.prepare(`INSERT INTO sr_attendance(${recordColumns}) VALUES(${recordColumns.map(()=>'?')}) ON CONFLICT(id) DO UPDATE SET seat=excluded.seat,state=excluded.state,last_at=excluded.last_at,confirmed_by=excluded.confirmed_by,confirmed_name=excluded.confirmed_name,confirmed_at=excluded.confirmed_at,version=excluded.version,note=excluded.note`,...recordColumns.map(k=>r[k]??null));}
function saveSession(db,s){const keys=['id','date','label','academic_year','schedule_id','starts_at','ends_at'];return db.prepare(`INSERT OR IGNORE INTO sr_sessions(${keys}) VALUES(${keys.map(()=>'?')})`,...keys.map(k=>s[k]));}
function event(db,{requestId=uid(),fingerprint='',action,sessionId=null,personId=null,at=iso(),actor,reason='',record}){
 return db.prepare('INSERT INTO sr_events(id,request_id,fingerprint,action,session_id,person_id,at,actor,reason,record) VALUES(?,?,?,?,?,?,?,?,?,?)',uid(),requestId,fingerprint,action,sessionId,personId,at,actor,reason,JSON.stringify(record));
}
async function commit(db,ctx,st,actor,statements){
 const id=uid();await db.batch([
  db.prepare('INSERT INTO sr_write_guards(id,revision,policy_revision,tt_revision,term_id,at,kind,token_hash,origin,record_id,record_version,session_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id,st.revision,st.policy_revision,ctx.revision,ctx.term,Date.now(),actor.kind,actor.token_hash||null,actor.origin||null,actor.record_id||null,actor.record_version??null,actor.session_id||null),
  ...statements,db.prepare('UPDATE sr_state SET revision=revision+1,policy_revision=policy_revision+? WHERE id=1',actor.kind==='admin'?1:0),db.prepare('DELETE FROM sr_write_guards WHERE id=?',id)
 ]);
}
function adminActor(session){return {kind:'admin',token_hash:session.token_hash};}
function requireRevision(st,req){if(req.expectedRevision!==st.revision)A.fail(409,'SR_CONFLICT','출석이나 설정이 변경되었습니다. 새로고침한 뒤 다시 저장하세요.');}
async function findStudent(db,ctx,n){
 return db.first(`SELECT s.*,l.person_id,coalesce(m.enabled,1) AS eligible FROM students s JOIN student_person_links l ON l.term_id=s.term_id AND l.student_id=s.id LEFT JOIN sr_members m ON m.person_id=l.person_id WHERE s.term_id=? AND s.grade=? AND s.class_num=? AND s.number=? AND s.status='재학'`,ctx.term,n[0],String(Number(n.slice(1,3))),String(Number(n.slice(3))));
}
async function openSession(db,ctx,now){
 if(!await enabled(db,ctx))A.fail(409,'CLOSED','현재 출석 접수를 받지 않습니다.');
 const rule=await db.first('SELECT * FROM sr_schedules WHERE term_id=? AND effective_date<=? ORDER BY effective_date DESC,version DESC LIMIT 1',ctx.term,D.localTime(now).date);
 const s=D.currentSession(rule?[rule]:[],ctx,now);if(!s)A.fail(409,'CLOSED','현재 접수할 회차가 없습니다.');return s;
}
const studentKeyFor=(personId,term)=>digest(JSON.stringify([personId,term]));
async function requireStudentKey(key,personId,term){
 if(key!==undefined&&key!==await studentKeyFor(personId,term))A.fail(409,'STUDENT_CHANGED','학생 정보가 변경되었습니다. 이름 확인을 다시 하세요.');
}
async function replay(db,id,fingerprint,term,studentKey){
 const e=await db.first('SELECT fingerprint,record,session_id,person_id FROM sr_events WHERE request_id=?',id);if(!e)return null;
 if(e.fingerprint!==fingerprint||!e.session_id?.startsWith(term+':'))A.fail(409,'REQUEST_REUSED','요청 내용이나 학기가 달라졌습니다. 입력을 다시 확인하세요.');
 await requireStudentKey(studentKey,e.person_id,term);
 return JSON.parse(e.record);
}
// https://developers.cloudflare.com/d1/observability/debug-d1/#list-of-d1_errors
const matchesD1=(error,pattern)=>pattern.test(error.message)||pattern.test(error.cause?.message);
const capacityWindow=/D1 DB is overloaded\. Too many resources consumed within a 10 second window/i;
export function isTransientStudyroomD1(error){
 return matchesD1(error,capacityWindow)||matchesD1(error,/Network connection lost|DB storage caused object to be reset|reset because its code was updated|Replica disconnected from primary|Cannot resolve D1 DB due to transient issue on remote node|Can't read from request stream because client disconnected|D1 DB is overloaded\. (?:Requests queued for too long|Too many requests queued)/i);
}
export function retryStudent(){A.fail(503,'SR_RETRY','접속이 많아 저장하지 못했습니다. 출석 제출을 다시 누르세요.');}
async function student(db,ctx,req,submit){
 const n=D.number(req.studentNumber),seat=D.seat(req.seat),fingerprint=submit?await digest(JSON.stringify(['submit',n,seat])):null;
 if(submit)D.requestId(req.requestId);
 for(let attempt=0;attempt<5;attempt++){
  try{
   if(submit){const prior=await replay(db,req.requestId,fingerprint,ctx.term,req.studentKey);if(prior)return prior;}
   if(attempt){const next=await S.context(db);if(next.term!==ctx.term)A.fail(409,'TERM_CHANGED','학기가 변경되었습니다. 다시 접속하세요.');ctx=next;}
   const now=iso(),[st,person]=await Promise.all([layoutState(db),findStudent(db,ctx,n)]);
   requireSeat(st,seat);
   const s=await openSession(db,ctx,now);
   if(!person||!person.eligible)A.fail(404,'NOT_ELIGIBLE','이용 가능한 학생 정보가 없습니다. 교사에게 확인하세요.');
   if(submit&&req.expectedSessionId&&req.expectedSessionId!==s.id)A.fail(409,'SESSION_CHANGED','학기 또는 회차가 변경되었습니다. 학생 정보를 다시 확인하세요.');
   const info={studentNumber:n,name:person.name,seat,session:{id:s.id,label:s.label,date:s.date,endsAt:s.ends_at}};
   if(!submit)return {...info,studentKey:await studentKeyFor(person.person_id,ctx.term)};
   await requireStudentKey(req.studentKey,person.person_id,ctx.term);
   const previous=await db.first('SELECT * FROM sr_attendance WHERE session_id=? AND person_id=?',s.id,person.person_id);
   const r={id:previous?.id||uid(),session_id:s.id,person_id:person.person_id,term_id:ctx.term,student_id:person.id,student_number:n,name:person.name,seat,state:'active',first_at:previous?.first_at||now,last_at:now,confirmed_by:previous?.seat===seat&&previous.state==='active'?previous.confirmed_by:null,confirmed_name:previous?.seat===seat&&previous.state==='active'?previous.confirmed_name:null,confirmed_at:previous?.seat===seat&&previous.state==='active'?previous.confirmed_at:null,version:(previous?.version||0)+1,note:previous?.note||''};
   if(previous)for(const k of ['term_id','student_id','student_number','name'])r[k]=previous[k];
   const reply={...info,recordId:r.id,submittedAt:r.first_at};
   await commit(db,ctx,st,{kind:'student',record_id:previous?.id,record_version:previous?.version,session_id:s.id},[saveSession(db,s),saveRecord(db,r),event(db,{requestId:req.requestId,fingerprint,action:'submit',sessionId:s.id,personId:person.person_id,at:now,actor:'student',record:reply}),event(db,{action:'recordSnapshot',sessionId:s.id,personId:person.person_id,at:now,actor:'student',record:r})]);
   return reply;
  }catch(e){
   const closed=matchesD1(e,/sr_session_closed/),occupied=matchesD1(e,/UNIQUE.*sr_attendance.session_id, sr_attendance.seat/);
   const businessError=closed||occupied||e.status>=400&&e.status<500;
   const retryable=!businessError&&(isTransientStudyroomD1(e)||matchesD1(e,/sr_revision_conflict|sr_record_conflict|UNIQUE.*sr_attendance.session_id, sr_attendance.person_id/));
   if(retryable&&!matchesD1(e,capacityWindow)&&attempt<4){await new Promise(resolve=>setTimeout(resolve,30*2**attempt*(1+Math.random())));continue;}
   if(submit){
    try{const prior=await replay(db,req.requestId,fingerprint,ctx.term,req.studentKey);if(prior)return prior;}
    catch(error){if(error.code==='STUDENT_CHANGED'||!businessError)throw error;}
   }
   if(retryable)retryStudent();
   if(closed)A.fail(409,'CLOSED','회차가 마감되었습니다. 교사에게 확인하세요.');
   if(occupied)A.fail(409,'SEAT_OCCUPIED','이미 사용 중인 좌석입니다. 교사에게 확인하세요.');
   throw e;
  }
 }
}
export async function dashboardLayout(db,status,sessionId){
 const data=layoutData(status);
 if(!sessionId)return {...data,rows:[]};
 const sql="SELECT * FROM sr_attendance WHERE session_id=? AND state='active' ORDER BY student_number";
 const rows=await db.all(sql,sessionId),ids=new Set(data.layout.seats.map(s=>s.id));
 if(rows.every(r=>ids.has(r.seat)))return {...data,rows};
 const [latest,active]=await db.batch([db.prepare(layoutStateSQL),db.prepare(sql,sessionId)]);
 return {...layoutData(requireLayout(latest.results[0])),rows:active.results};
}
async function dashboard(db,ctx,env){
 const now=iso(),[st,rules,policy]=await db.batch([db.prepare(layoutStateSQL),currentRule(db,ctx,now),policyQuery(db,ctx)]);
 const status=requireLayout(st.results[0]),current=D.currentSession(rules.results,ctx,now);
 return {...await dashboardLayout(db,status,current?.id),revision:status.revision,...policyData(policy.results[0]),current,serverAt:now,lastRunAt:status.last_run_at,lastError:status.last_error,cronEnabled:env.STUDYROOM_CRON_ENABLED==='true',testLabel:env.STUDYROOM_TEST_MODE==='true'?'가상 검증':'',term:ctx.term,academicYear:ctx.settings.academicYear};
}
async function students(db,ctx,req){
 const search=String(req.search||'').trim().slice(0,80),q='%'+search+'%';
 const rows=await db.all(`SELECT s.id,s.name,s.status,s.grade,s.class_num,s.number,l.person_id,coalesce(m.enabled,1) AS eligible FROM students s JOIN student_person_links l ON l.term_id=s.term_id AND l.student_id=s.id LEFT JOIN sr_members m ON m.person_id=l.person_id WHERE s.term_id=? AND (s.name LIKE ? OR s.grade||printf('%02d',s.class_num)||printf('%02d',s.number) LIKE ?) ORDER BY s.grade,CAST(s.class_num AS INTEGER),CAST(s.number AS INTEGER) LIMIT 50`,ctx.term,q,q);
 const result=rows.map(s=>({...s,studentNumber:D.studentNumber(s),current:true})),seen=new Set(result.map(s=>s.person_id));
 if(search){const history=await db.all('SELECT person_id,name,student_number FROM sr_attendance WHERE name LIKE ? OR student_number LIKE ? ORDER BY last_at DESC LIMIT 100',q,q);for(const s of history)if(!seen.has(s.person_id)){seen.add(s.person_id);result.push({person_id:s.person_id,name:s.name,studentNumber:s.student_number,current:false});}}
 return {students:result};
}
async function query(db,ctx,req){
 const from=D.date(req.from),to=D.date(req.to);D.check(from<=to&&new Date(to)-new Date(from)<=366*86400000,'조회 기간은 1년 이내로 선택하세요.');
 const offset=req.offset||0;D.check(Number.isInteger(offset)&&offset>=0&&offset<=100000,'조회 위치를 확인하세요.');
 const conditions=['a.term_id=?','s.date BETWEEN ? AND ?'],args=[ctx.term,from,to];
 if(req.personId){D.check(typeof req.personId==='string'&&req.personId.length<=220,'학생을 선택하세요.');conditions.push('a.person_id=?');args.push(req.personId);}
 const label="CASE s.label WHEN '아침' THEN '오전' ELSE s.label END";
 if(req.sessionLabel){
  D.check(['오전','오후','야간'].includes(req.sessionLabel),'회차를 확인하세요.');
  conditions.push(label+'=?');args.push(req.sessionLabel);
 }
 if(!req.includeCancelled)conditions.push("a.state='active'");
 // Date lookups start with the indexed sessions instead of scanning a whole term's attendance.
 // The term index scans everyone's attendance when looking up one person's history.
 const where=conditions.join(' AND '),base=(req.personId?' FROM sr_attendance a INDEXED BY sr_attendance_person JOIN sr_sessions s ON s.id=a.session_id':' FROM sr_sessions s CROSS JOIN sr_attendance a ON a.session_id=s.id')+' WHERE '+where;
 const records='SELECT a.*,s.date,'+label+' AS label,s.academic_year'+base+' ORDER BY s.date DESC,s.starts_at,s.id,a.student_number';
 if(req.recordsOnly===true){
  const rows=await db.all(records+' LIMIT 201 OFFSET ?',...args,offset);
  return {rows:rows.slice(0,200),offset,next:rows.length>200?offset+200:null};
 }
 const calendar="SELECT s.date,count(*) AS records,count(DISTINCT a.person_id) AS students"+base+' GROUP BY s.date ORDER BY s.date';
 if(req.calendarOnly===true)return {calendar:await db.all(calendar,...args)};
 const [rows,days,totals]=await db.batch([
  db.prepare(records+' LIMIT 200 OFFSET ?',...args,offset),
  db.prepare(calendar,...args),
  db.prepare('SELECT count(*) AS records,count(DISTINCT s.date) AS days,count(DISTINCT a.person_id) AS students'+base,...args)
 ]);
 return {rows:rows.results,calendar:days.results,totals:totals.results[0],offset,next:offset+rows.results.length<totals.results[0].records?offset+rows.results.length:null};
}
async function changeAttendance(db,ctx,req,session){
 D.requestId(req.requestId);D.check(['note','cancel','restore','move','manual'].includes(req.change),'변경 작업을 확인하세요.');
 const reason=String(req.reason||'').trim(),note=String(req.note||'').trim();
 D.check(new TextEncoder().encode(note).length<=150,'비고는 150byte 이내로 입력하세요.');
 D.check(reason.length<=200,'변경 사유는 200자 이내로 입력하세요.');
 const actor='role:'+session.role;
 const fingerprint=await digest(JSON.stringify(['change',actor,req.change,req.recordId||'',req.studentNumber||'',req.seat||'',reason,note,req.expectedRecordVersion??null,req.expectedSessionId??null]));
 const prior=await replay(db,req.requestId,fingerprint,ctx.term);if(prior)return prior;
 const st=await layoutState(db),now=iso();let r,s,expectedRecord=null;
 if(req.change==='manual'){
  s=await openSession(db,ctx,now);if(req.expectedSessionId!==s.id)A.fail(409,'SESSION_CHANGED','회차가 변경되었습니다. 현재 회차를 확인하고 다시 등록하세요.');
  const person=await findStudent(db,ctx,D.number(req.studentNumber));D.check(person?.eligible,'이용 가능한 학생을 선택하세요.');requireSeat(st,D.seat(req.seat));
  const old=await db.first('SELECT * FROM sr_attendance WHERE session_id=? AND person_id=?',s.id,person.person_id);D.check(!old||old.state==='cancelled','이미 제출한 학생입니다.');
  r={id:old?.id||uid(),session_id:s.id,person_id:person.person_id,term_id:ctx.term,student_id:person.id,student_number:req.studentNumber,name:person.name,seat:req.seat,state:'active',first_at:old?.first_at||now,last_at:now,version:(old?.version||0)+1,confirmed_by:null,confirmed_name:null,confirmed_at:null,note};
  if(old){for(const k of ['term_id','student_id','student_number','name'])r[k]=old[k];if(req.note==null)r.note=old.note;}
  expectedRecord=old;
 }else{
  r=await db.first('SELECT * FROM sr_attendance WHERE id=? AND term_id=?',req.recordId||'',ctx.term);D.check(r,'출석 기록이 없습니다.');
  if(req.expectedRecordVersion!==r.version)A.fail(409,'SR_RECORD_CHANGED','이 학생의 출석이 변경되었습니다. 입력을 보관하고 기록을 다시 열어 확인하세요.');
  expectedRecord={id:r.id,version:r.version};
  if(req.change==='cancel'){r.state='cancelled';Object.assign(r,{confirmed_by:null,confirmed_name:null,confirmed_at:null});}
  if(['restore','move'].includes(req.change)){
   if(req.change==='move')r.seat=D.seat(req.seat);
   if(req.change==='move'||r.session_id===D.currentSession(await schedules(db,ctx),ctx,now)?.id)requireSeat(st,r.seat);
   r.state='active';Object.assign(r,{confirmed_by:null,confirmed_name:null,confirmed_at:null});
  }
  if(req.change==='note'||req.note!=null)r.note=note;
  r.last_at=now;r.version++;
 }
 await commit(db,ctx,st,{kind:'attendance',token_hash:session.token_hash,record_id:expectedRecord?.id,record_version:expectedRecord?.version,session_id:s?.id},[...(s?[saveSession(db,s)]:[]),saveRecord(db,r),event(db,{requestId:req.requestId,fingerprint,action:req.change,sessionId:r.session_id,personId:r.person_id,actor,reason,record:r})]);return r;
}
async function saveLayout(db,ctx,req,session){
 const layout=D.layout(req.layout),ids=new Set(layout.seats.map(s=>s.id));
 for(let attempt=0;;attempt++){
  const now=iso();
  const [status,rules,active]=await db.batch([
   db.prepare(layoutStateSQL),currentRule(db,ctx,now),
   db.prepare("SELECT a.session_id,a.seat FROM sr_sessions s JOIN sr_attendance a ON a.session_id=s.id WHERE s.date=? AND a.term_id=? AND a.state='active' ORDER BY a.seat",D.localTime(now).date,ctx.term)
  ]);
  const st=requireLayout(status.results[0]);
  if(req.expectedLayoutVersion!==st.layoutVersion)A.fail(409,'LAYOUT_CONFLICT','다른 관리자가 좌석 배치를 변경했습니다.');
  const current=D.currentSession(rules.results,ctx,now);
  const removed=active.results.filter(r=>r.session_id===current?.id&&!ids.has(r.seat)).map(r=>r.seat);
  D.check(!removed.length,'출석 중인 좌석은 없앨 수 없습니다. '+removed.join(', '));
  const version=st.layoutVersion+1,at=iso(),actor='role:admin';
  try{
   await commit(db,ctx,st,adminActor(session),[
    db.prepare('INSERT INTO sr_layouts(id,version,layout,created_at,actor) VALUES(?,?,?,?,?)',uid(),version,JSON.stringify(layout),at,actor),
    event(db,{action:'layout',actor,at,record:{version}})
   ]);
   return {layoutVersion:version,layout,baseRevision:st.revision,revision:st.revision+1};
  }catch(error){
   if(!matchesD1(error,/sr_revision_conflict/))throw error;
   if(attempt>=6)A.fail(409,'LAYOUT_BUSY','접속이 많아 배치를 저장하지 못했습니다. 다시 저장하세요.');
   await new Promise(resolve=>setTimeout(resolve,15*2**attempt*(1+Math.random())));
  }
 }
}
async function configure(db,ctx,req,session){
 const st=await state(db);requireRevision(st,req);D.check(typeof req.enabled==='boolean','접수 상태를 확인하세요.');const statements=[];
 const existing=await schedules(db,ctx);
 if(req.schedule){const today=D.localTime(iso()).date,r=D.schedule(req.schedule,today);if(existing.some(s=>s.effective_date<=today)&&r.effectiveDate===today)A.fail(409,'SCHEDULE_IN_USE','기존 회차를 보존하도록 새 시정은 내일 이후 적용하세요.');
  statements.push(db.prepare('INSERT INTO sr_schedules(id,effective_date,definitions,version,created_at,actor,term_id) VALUES(?,?,?,?,?,?,?)',uid(),r.effectiveDate,JSON.stringify(r.definitions),st.revision+1,iso(),'role:admin',ctx.term));
 }
 if(req.enabled)D.check(req.schedule||existing.length,'시정을 먼저 입력하세요.');
 statements.push(db.prepare('INSERT INTO sr_term_policy(term_id,enabled) VALUES(?,?) ON CONFLICT(term_id) DO UPDATE SET enabled=excluded.enabled',ctx.term,req.enabled?1:0),event(db,{action:'configuration',actor:'role:admin',record:{term:ctx.term,enabled:req.enabled,schedule:req.schedule||null}}));
 await commit(db,ctx,st,adminActor(session),statements);return true;
}
export async function runStudyroomSchedule(db,now=iso()){
 let closed=0;
 // Bound each invocation for the free CPU budget; later ticks close the backlog.
 for(let attempts=0;attempts<3&&closed<1;attempts++){
  const ctx=await S.context(db),st=await state(db),s=await db.first("SELECT * FROM sr_sessions WHERE status='open' AND ends_at<=? ORDER BY ends_at LIMIT 1",now);if(!s)break;
  const rows=await db.all('SELECT * FROM sr_attendance WHERE session_id=? ORDER BY id',s.id),content=JSON.stringify(rows),sha=await digest(content);
  try{await commit(db,ctx,st,{kind:'system'},[
   db.prepare('INSERT INTO sr_archives(session_id,content,sha256,record_count,created_at) VALUES(?,?,?,?,?)',s.id,content,sha,rows.length,now),
   db.prepare("UPDATE sr_sessions SET status='closed',closed_at=? WHERE id=? AND status='open'",now,s.id),
   event(db,{requestId:'close:'+s.id,action:'close',sessionId:s.id,at:now,actor:'scheduler',record:{count:rows.length,sha256:sha}})
  ]);closed++;}catch(e){if(/sr_revision_conflict|UNIQUE.*sr_archives/.test(e.message))continue;await db.batch([db.prepare('UPDATE sr_state SET last_error=? WHERE id=1','자동 마감을 완료하지 못했습니다. 기록은 보존되며 재시도합니다.')]);throw e;}
 }
 await db.batch([db.prepare('UPDATE sr_state SET last_run_at=?,last_error=NULL WHERE id=1',now)]);return {closed};
}
export async function studyroom(db,ctx,env,req,request){
 const op=req.op;
 if(['studentInfo','submit'].includes(op)){await A.rateLimit(db,request,'sr-student',1200);return student(db,ctx,req,op==='submit');}
 const adminOps=new Set(['saveLayout','configuration','refreshInterval','setMember','linkStudent','export','closeDue']);
 const session=await A.authenticate(db,request,adminOps.has(op)?'admin':'teacher',env);
 if(req.viewTerm&&req.viewTerm!==ctx.term)A.fail(409,'TERM_CHANGED','활성 학기가 변경되었습니다.');
 if(op==='dashboard')return dashboard(db,ctx,env);
 if(op==='students')return students(db,ctx,req);
 if(op==='query')return query(db,ctx,req);
 if(op==='history'){D.check(typeof req.recordId==='string','출석 기록을 선택하세요.');return {events:await db.all('SELECT e.id,e.action,e.at,e.actor,e.reason,e.record FROM sr_events e JOIN sr_attendance a ON a.session_id=e.session_id AND a.person_id=e.person_id WHERE a.id=? AND a.term_id=? ORDER BY e.seq',req.recordId,ctx.term)};}
 if(op==='change')return changeAttendance(db,ctx,req,session);
 if(op==='configuration')return configure(db,ctx,req,session);
 if(op==='refreshInterval'){
  D.check([0,15,30,60,120,300].includes(req.seconds),'자동 새로고침 간격을 선택하세요.');
  const st=await state(db);requireRevision(st,req);
  await commit(db,ctx,st,adminActor(session),[
   db.prepare('INSERT INTO sr_refresh_intervals(term_id,seconds) VALUES(?,?) ON CONFLICT(term_id) DO UPDATE SET seconds=excluded.seconds',ctx.term,req.seconds),
   event(db,{action:'refreshInterval',actor:'role:admin',record:{term:ctx.term,seconds:req.seconds}})
  ]);return true;
 }
 if(op==='saveLayout')return saveLayout(db,ctx,req,session);
 if(op==='settings'){
  const [status,rules,policy]=await db.batch([db.prepare(layoutStateSQL),db.prepare(schedulesSQL,ctx.term),policyQuery(db,ctx)]);
  const st=requireLayout(status.results[0]);
  return {...layoutData(st),...policyData(policy.results[0]),revision:st.revision,schedules:rules.results};
 }
 if(op==='setMember'){
  const st=await state(db);requireRevision(st,req);D.check(typeof req.enabled==='boolean'&&await db.first('SELECT id FROM student_people WHERE id=?',req.personId||''),'학생·이용 상태를 확인하세요.');
  await commit(db,ctx,st,adminActor(session),[db.prepare('INSERT INTO sr_members VALUES(?,?) ON CONFLICT(person_id) DO UPDATE SET enabled=excluded.enabled',req.personId,req.enabled?1:0),event(db,{action:'membership',actor:'role:admin',personId:req.personId,record:{enabled:req.enabled}})]);return true;
 }
 if(op==='linkStudent'){
  const st=await state(db);requireRevision(st,req);D.check(typeof req.studentId==='string'&&typeof req.personId==='string','연결할 학생을 선택하세요.');
  const old=await db.first('SELECT person_id FROM student_person_links WHERE term_id=? AND student_id=?',ctx.term,req.studentId);
  D.check(old&&await db.first('SELECT id FROM students WHERE term_id=? AND id=?',ctx.term,req.studentId)&&await db.first('SELECT id FROM student_people WHERE id=?',req.personId),'연결할 학생 정보가 없습니다.');
  D.check(!await db.first('SELECT id FROM sr_attendance WHERE person_id=? LIMIT 1',old.person_id),'현재 학생에게 이미 출석이 있습니다. 이력 병합을 먼저 검토하세요.');
  D.check(!await db.first('SELECT student_id FROM student_person_links WHERE term_id=? AND person_id=? AND student_id!=?',ctx.term,req.personId,req.studentId),'같은 학기의 다른 학생과 연결되어 있습니다.');
  await commit(db,ctx,st,adminActor(session),[db.prepare('UPDATE student_person_links SET person_id=? WHERE term_id=? AND student_id=?',req.personId,ctx.term,req.studentId),event(db,{action:'personLink',actor:'role:admin',personId:req.personId,record:{term:ctx.term,studentId:req.studentId,previousPersonId:old.person_id}})]);return true;
 }
 if(op==='closeDue')return runStudyroomSchedule(db);
 if(op==='export'){
  const data={};for(const table of ['student_people','student_person_links','sr_state','sr_term_policy','sr_members','sr_schedules','sr_sessions','sr_attendance','sr_events','sr_archives','sr_layouts'])data[table]=await db.all('SELECT * FROM '+table);
  const after=await state(db),tt=await S.context(db);D.check(data.sr_state[0].revision===after.revision&&tt.revision===ctx.revision&&tt.term===ctx.term,'자료가 변경되었습니다. 다시 내보내세요.');return {format:'school-studyroom-export',schemaVersion:1,exportedAt:iso(),data,sha256:await digest(JSON.stringify(data))};
 }
 A.fail(404,'NOT_FOUND','스터디룸 요청을 찾을 수 없습니다.');
}
