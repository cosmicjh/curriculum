import {solveTimetable} from '../course-allocation/shared/timetable-cpsat.js';
import {findTimetableCauses} from '../course-allocation/shared/timetable-cause-finder.js';

self.onmessage=async({data})=>{
  try{
    if(!self.crossOriginIsolated)throw Error('계산 페이지의 보안 헤더를 확인하세요.');
    const api=await import('./lib/browser/cp-sat.js');
    api.setCloudNoticeEnabled(false);
    if(data.type==='find-causes'){
      const result=await findTimetableCauses(data.model,data.options,{
        blockBanRows:data.blockBanRows,
        warnings:data.warnings,
        solve:async(model,options,probe)=>{
          const result=await solveTimetable(model,options,api,{...probe,limits:[data.seconds,0,0],workers:data.workers});
          return result.stages.find(stage=>stage.stage==='1')?.status??result.status;
        },
        onProgress:progress=>self.postMessage({type:'cause-progress',progress}),
      });
      self.postMessage({type:'cause-result',result});
      return;
    }
    const result=await solveTimetable(data.model,data.options,api,{
      limits:data.limits,workers:data.workers,warmStart:data.warmStart,
      onProgress:progress=>self.postMessage({type:'progress',progress})
    });
    self.postMessage({type:'result',result});
  }catch(error){self.postMessage({type:'error',message:error.message});}
};
