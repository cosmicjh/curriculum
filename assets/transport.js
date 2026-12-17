(function(global){
 'use strict';
 const api=new URL(global.TIMETABLE_CONFIG?.apiBase||'/api/',location.href),cross=api.origin!==location.origin;
 if(cross&&(api.protocol!=='https:'||api.pathname!=='/api/'||api.search||api.hash||api.username||api.password))throw Error('API 주소를 확인하세요.');
 const reads=new Set(['allocation','bootstrap','student','teacherBootstrap','teacher','roster','classBatch','adminBootstrap','adminStudent','adminSections','adminLinks','adminLessons','adminHistory','adminSettings','previewImport','downloadBackup','toolTransfer','courseTransfer','solverSettings']);
 const rememberedKey='timetable.rememberedTeacher',tabKey='timetable.tabSession';
 const validToken=token=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
 function rememberedTeacher(){
  try{
   const saved=JSON.parse(localStorage.getItem(rememberedKey)||'null');
   if(saved?.role==='teacher'&&saved.expiresAt>Date.now()&&(cross?validToken(saved.token):saved.token==='cookie'))return saved;
   localStorage.removeItem(rememberedKey);
  }catch{}
  return null;
 }
 function storeTeacher(session){
  try{if(session)localStorage.setItem(rememberedKey,JSON.stringify(session));else localStorage.removeItem(rememberedKey);}catch{}
 }
 let memorySession=null,expiryTimer;
 function setSession(session){
  memorySession=session;
  clearTimeout(expiryTimer);
  if(!cross)return;
  try{
   if(['teacher','admin'].includes(session?.role))sessionStorage.setItem(tabKey,JSON.stringify(session));
   else sessionStorage.removeItem(tabKey);
  }catch{}
  if(session)expiryTimer=setTimeout(()=>{
   if(session.expiresAt<=Date.now())activeSession();
   else setSession(session);
  },Math.min(Math.max(0,session.expiresAt-Date.now()),2147483647));
 }
 function activeSession(){
  if(memorySession&&memorySession.expiresAt<=Date.now()){
   if(memorySession.role==='teacher')rememberedTeacher();
   setSession(null);
  }
  return memorySession;
 }
 if(cross){
  let saved;
  try{saved=JSON.parse(sessionStorage.getItem(tabKey)||'null');}catch{}
  setSession(['teacher','admin'].includes(saved?.role)&&validToken(saved.token)&&Number.isFinite(saved.expiresAt)&&saved.expiresAt>Date.now()?saved:rememberedTeacher());
 }
 const loginPreparations=new Map();
 function prepareLogin(role){
  if(!['teacher','admin'].includes(role))return Promise.reject(Error('사용자 유형을 선택하세요.'));
  let entry=loginPreparations.get(role);
  if(!entry||Date.now()-entry.at>30000){
   entry={at:Date.now(),promise:Promise.all([import('./password.js'),request('passwordParameters',{role})])};
   loginPreparations.set(role,entry);
   entry.promise.catch(()=>{if(loginPreparations.get(role)===entry)loginPreparations.delete(role);});
  }
  return entry.promise;
 }
 function tabSession(role){
  const active=activeSession();
  if(active&&active.role===role)return {token:'memory',role,expiresAt:active.expiresAt};
  return null;
 }
 function hasSession(role){return !cross||Boolean(tabSession(role)||role==='teacher'&&tabSession('admin'));}
 async function request(action,args={},{timeoutMs}={}){
  if(!/^[A-Za-z][A-Za-z0-9]*$/.test(action))throw Error('API 요청을 확인하세요.');
  const started=performance.now(),payload={...args};delete payload.token;
  async function send(name,data){
   const quickRead=name==='login'||reads.has(name)&&!['previewImport','downloadBackup','classBatch'].includes(name)||name==='passwordParameters'||name==='classSwap'&&['load','resume'].includes(data.swapAction)||name==='courseWorkspace'&&data.method==='GET'||name==='studyroom'&&['dashboard','query','students','settings','history'].includes(data.op);
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs??(quickRead?15000:110000));
   const sentSession=activeSession();
   try{const response=await fetch(new URL(name,api),{method:'POST',credentials:cross?'omit':'same-origin',cache:'no-store',headers:{'Content-Type':'application/json',...(cross&&sentSession?{Authorization:'Bearer '+sentSession.token}:{})},body:JSON.stringify(data),signal:controller.signal});
    function responseError(code,message){return Object.assign(Error(message),{code,status:response.status,...(timeoutMs!==undefined&&response.status===429?{retryAfter:response.headers.get('Retry-After')}:{})});}
    const upstreamError=()=>responseError('UPSTREAM_ERROR','서버 응답을 확인하지 못했습니다 ('+response.status+'). 입력 자료를 보관하고 자료 목록에서 저장 여부를 확인하세요.');
    if(!response.headers.get('Content-Type')?.includes('application/json'))throw upstreamError();
    const body=await response.text();let result;
    try{result=JSON.parse(body);}catch(e){if(timeoutMs!==undefined&&(response.status>=500||response.status===429))throw upstreamError();throw e;}
    const perf=global.TIMETABLE_PERF||(global.TIMETABLE_PERF=[]);perf.push({action:name,elapsedMs:Math.round(performance.now()-started),bytes:Number(response.headers.get('Content-Length'))||new TextEncoder().encode(body).length,serverTiming:response.headers.get('Server-Timing'),rowsRead:Number(response.headers.get('X-D1-Rows-Read')),rowsWritten:Number(response.headers.get('X-D1-Rows-Written'))});if(perf.length>80)perf.shift();
    if(!result.ok){
     const error=responseError(result.code,result.error||'요청을 처리하지 못했습니다.');
     if(result.code==='AUTH_REQUIRED'){
      if(cross&&sentSession!==memorySession)error.staleSession=true;
      else{
       if(action==='login'||memorySession?.role==='teacher'||!cross)storeTeacher(null);
       setSession(null);
      }
     }
     throw error;
    }
    return result.data;
   }catch(e){
    if(e.name==='AbortError'){
     const error=Error(quickRead?'조회 응답이 지연되었습니다. 다시 조회해 주세요.':'응답을 확인하지 못했습니다. 입력값을 보관하고 새로고침하여 저장 결과를 확인하세요.');
     if(timeoutMs!==undefined)error.code='TIMEOUT';
     throw error;
    }
    if(e instanceof TypeError&&/fetch|network|load failed/i.test(e.message)){const error=Error('서버에 연결하지 못했습니다. 입력 자료는 유지됩니다. 재시도 전에 자료 목록에서 저장 여부를 확인하세요.');error.code='NETWORK_ERROR';throw error;}
    throw e;
   }finally{clearTimeout(timer);}
  }
  let data;
  if(action==='login'&&payload.role!=='student'){
   const password=payload.password,[{stretchPassword},p]=await prepareLogin(payload.role);loginPreparations.delete(payload.role);
   payload.password=await stretchPassword(password,p);payload.credentialEpoch=p.epoch;
   try{data=await send(action,payload);}catch(error){
    if(error.code!=='AUTH_REQUIRED')throw error;
    const fresh=await send('passwordParameters',{role:payload.role});
    if(fresh.epoch===p.epoch)throw error;
    payload.password=await stretchPassword(password,fresh);payload.credentialEpoch=fresh.epoch;
    data=await send(action,payload);
   }
  }else{
   if(action==='changePassword'){
    const [{stretchPassword,newSalt},p]=await Promise.all([import('./password.js'),send('passwordParameters',{role:'admin'})]);
    const password=payload.newPassword;if(typeof password!=='string'||password.length<4||password.length>128)throw Error('새 비밀번호는 4–128자로 입력하세요.');payload.currentPassword=await stretchPassword(payload.currentPassword,p);payload.currentEpoch=p.epoch;payload.passwordSalt=newSalt();payload.passwordProof=await stretchPassword(password,{salt:payload.passwordSalt});payload.passwordLength=password.length;delete payload.newPassword;
   }
   try{data=await send(action,payload);}catch(e){if(reads.has(action)&&e.code==='READ_CHANGED')data=await send(action,payload);else throw e;}
  }
  if(action==='login'){
   if(cross&&!validToken(data.token))throw Error('로그인 응답을 확인하세요.');
   const session={token:data.token,role:data.role,expiresAt:data.expiresAt};
   storeTeacher(data.role==='teacher'&&payload.rememberTeacher===true?session:null);
   if(cross){setSession(session);return {...data,token:'memory'};}
  }
  if(action==='logout'||action==='changePassword'&&payload.role==='teacher')storeTeacher(null);
  if(action==='logout'||action==='changePassword')loginPreparations.clear();
  if(action==='logout'||action==='changePassword'&&payload.role===memorySession?.role)setSession(null);
  return data;
 }
 global.TTApi={request,hasSession,tabSession,prepareLogin,rememberedTeacher,isCrossOrigin:cross};
})(window);
