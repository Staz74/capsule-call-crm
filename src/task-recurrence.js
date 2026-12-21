(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.ccTaskRecurrence=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  function dateRangeFrom(start,end,rule){
    const values=[];let day=new Date(`${start}T12:00:00Z`),last=new Date(`${end}T12:00:00Z`),guard=0;
    const weekdays=Array.isArray(rule.weekdays)?rule.weekdays.map(Number):[1,2,3,4,5];
    while(day<=last&&guard++<370){
      const iso=day.toISOString().slice(0,10),weekday=day.getUTCDay();
      const origin=new Date(`${start}T12:00:00Z`);
      const offset=(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate())-Date.UTC(origin.getUTCFullYear(),origin.getUTCMonth(),origin.getUTCDate()))/86400000;
      let due=false;
      if(rule.frequency==="daily")due=weekdays.includes(weekday);
      else if(rule.frequency==="weekly")due=weekdays.includes(weekday);
      else if(rule.frequency==="monthly")due=day.getUTCDate()===Math.min(Math.max(1,Number(rule.month_day)||1),new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+1,0)).getUTCDate());
      if(due&&(offset>0||rule.includeStart))values.push(iso);
      day.setUTCDate(day.getUTCDate()+1);
    }
    return values;
  }
  function missingDates(dates,existingOccurrences){
    const existing=new Set((existingOccurrences||[]).map(item=>typeof item==="string"?item:item?.due_at).filter(Boolean));
    return (dates||[]).filter(due=>!existing.has(due));
  }
  // Only repair automatic daily obligations when their recorded completion is
  // corroborated by the source records. Never infer completion from a title.
  function reconcileDailyCompletions(state,today){
    const tasks=Array.isArray(state.tasks)?state.tasks:[];
    const history=Array.isArray(state.taskHistory)?state.taskHistory:[];
    const reports=Array.isArray(state.reports)?state.reports:[];
    const quality=Array.isArray(state.qualityHistory)?state.qualityHistory:[];
    const coaching=Array.isArray(state.coachingHistory)?state.coachingHistory:[];
    const reportKinds={dailyReport:"Rapport journalier",morning:"Réunion du matin",evening:"Réunion du soir",trainingMeeting:"Réunion formation",urgentMeeting:"Réunion urgence"};
    let changed=false;
    const result=tasks.map(task=>{
      if(!["À faire","En cours"].includes(task.status)||task.reopenedAt||task.reopened_at)return task;
      const id=String(task.id||""),daily=id.match(/^auto:(dailyReport|morning|evening|trainingMeeting|urgentMeeting):(\d{4}-\d{2}-\d{2})$/);
      const qualityId=id.match(/^auto:(listen|coach):([^:]+):(\d{4}-\d{2}-\d{2}):(\d+)$/);
      const day=daily?.[2]||qualityId?.[3];
      if(!day||day>=today)return task;
      const entry=history.find(item=>String(item.taskId||item.task_id||"")===id&&Number.isFinite(Date.parse(item.completedAt||"")));
      if(!entry)return task;
      let verified=false;
      if(daily)verified=reports.some(row=>String(row.date||"").slice(0,10)===day&&row.kind===reportKinds[daily[1]]);
      else if(qualityId[1]==="listen"){
        const q=entry.details?.quality,c=entry.details?.coaching;
        verified=q?.id!=null&&c?.id!=null&&quality.some(row=>String(row.id)===String(q.id))&&coaching.some(row=>String(row.id)===String(c.id));
      }else{
        const employee=String(task.employee||entry.details?.employee||"").trim().toLocaleLowerCase("fr");
        const slot=Number(qualityId[4]);
        verified=!!employee&&slot>0&&coaching.filter(row=>String(row.date||"").slice(0,10)===day&&String(row.employee||"").trim().toLocaleLowerCase("fr")===employee).length>=slot;
      }
      if(!verified)return task;
      changed=true;
      return {...task,status:"Terminée",completedAt:entry.completedAt,completedOn:entry.completedOn||day,completedBy:entry.owner||task.owner};
    });
    return {tasks:result,changed};
  }
  return {dateRangeFrom,missingDates,reconcileDailyCompletions};
});
